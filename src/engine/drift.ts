/**
 * Drift detection: does a diagram still agree with the repository?
 *
 * A committed diagram is documentation, and documentation rots. A node can
 * record what it stands for -- `ref: "src/engine/layout.ts"`, or
 * `path#symbol` -- and this compares those claims against the working tree.
 *
 * Deliberately shallow: no model, no import graph, just existence. Being cheap
 * and quiet matters more here than being thorough, because a check that is slow
 * or cries wolf gets switched off, and then it catches nothing at all.
 *
 * Two rules keep false positives near zero:
 *
 * - A node with no ref is skipped, never guessed at from its label ("Auth"
 *   could be anything). The one exception is a label that is unambiguously a
 *   path, which is reported as `inferred` so a caller can weigh it accordingly.
 * - Hand-drawn nodes are ignored entirely. A box someone sketched is an
 *   intention, not a claim about code that exists today.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";

import { parseSymbol, routeOf, symbolEvidence, type Assertion } from "./assert";
import {
  chainBreak,
  declarationMentions,
  declarationsOf,
  declaredShapes,
  numbersIn,
  numbersInSymbol,
  reaches,
  unsupportedMembers,
} from "./body";
import { checkFeeds, type FeedsCandidate, type FeedsWithheld } from "./feeds";
import { followAnchors, type FollowedRef, type StaleAnchor, type Trail } from "./follow";
import type { BoardFile } from "./board-file";
import {
  arrowClaimError, boxClaimError, isClosedClaim, isHandlesClaim, valueClaimError,
  type ArrowClaim,
} from "./claim";
import { checkClosed, type ClosedBreach } from "./closed";
import { checkHandles, type HandlesWithheld } from "./handles";
import { runTimeChoices } from "./choices";
import { connects, refIsStale, type CodeGraphOption } from "./codegraph";
import { readDependencies, readerCanPlace } from "./deps";
import { spelledHere, wholeName } from "./declared";
import type { BindingFault } from "./damage";
import { partsInclude, type DeclaredAt, type ImportTarget, type MemberTarget, type TypeParts } from "./compiler-questions";
import {
  askFits, askHasMember, askMember, askTypeParts, declaredIn, declaresAlias, gateRed, unwrittenNames, WRITTEN,
  type CompilerSaid, type GateWithdrawn, type RedRests, type Site,
} from "./gate";
import { generatedRef, NEVER_WALK } from "./generated";
import { readGraph, type Provenance, type RecoveredGraph, type RecoveredNode } from "./graph";
import { licenceFor, mayAccuse } from "./licence";
import { outsideCallsIn } from "./outside";
import { lackingPhrase } from "./summary";
import { lackingEnd, onlyTypes, PART_NEEDED, PART_WORDS, type LackingEnd, type ValueKind } from "./parts";
import { languageOf, type Language } from "./parse";
import { ledgerAdditions, type Ledger } from "./ledger";
import { checkNeeds, type NeedsWithheld } from "./needs";
import {
  callImports, type CallSide, type CallSitePlaced, type CallsNotClosed, type CallsRefutedEvidence, type CallsVerdict, type CallsWithheld, EXTERNAL_RECEIVER,
  classNamesRuledOut, mayBeAKindOf, typeTailRoutineCount, type ReceiverResolution, bindingsIn, callSitesIn, callsBetween, callsIntoType, compiledBodiesFor, isTypeName, placeName,
  routineDeclaredOn, spelledLikeARunner,
} from "./calls";
import type { CompiledCrate } from "./compiled-calls";
import { newReachCache, reachBetween, type ReachCache, type ReachHop } from "./reach";
import { constructions, ownObjectRunsUnwritten, routineNamesIn, type ConstructsNames, type ConstructsWithheld } from "./constructs";
import {
  type AccessesWithheld, type NotReadEvidence, declaresMember, memberAccesses, memberNamed, membersReadAt,
  membersReadByName, readsMember, routineReadAt, routinesReadByName,
} from "./accesses";
import type { HandedWhole, RoutineReads } from "./resolution";
import { onlyATypeAlias, partsMayBe, standsFor } from "./alias";
import { heldTypes, type HoldsWithheld } from "./holds";
import { conformedTypes, declaredBases, type ConformsWithheld } from "./conforms";
import { overridesIn, type Overrides } from "./overrides";
import { inProduct, isTestFile, storedIn, type Stored, type StoredSource } from "./stored";
import { ownerView, pickingOwner } from "./owner";
import { signatureNames, type SignatureWithheld } from "./signature";
import { resolveDependency, type ConfigCache } from "./resolve";
import { boardIsNewer, newerBuildClaimError } from "./version";
import type { Workspace } from "./workspace";
import { COLON_LINE, LINE_NUMBERS, LONE_LINE, ownerIsHere, writtenName } from "./lines";
export { pointsAtLines, pointsAtQualified } from "./lines";

export type DriftKind =
  | "missing-file"
  | "missing-symbol"
  | "unresolvable-ref"
  | "empty-ref"
  /**
   * A ref pointing into build output: `target/`, `dist/`, `node_modules/`.
   *
   * Not `unresolvable-ref`, which says "that is not a path in this repo at all",
   * and would be a false statement here — the path is in the repo, the file is
   * on disk, and that is exactly the problem. A generated file resolves, passes,
   * and keeps passing while the source it was compiled from is renamed, moved or
   * deleted, so the box goes green once and never speaks again (#166).
   *
   * The only finding here that is about the *ref* rather than about the code:
   * nothing in the tree has drifted, and no edit to the code can clear it. The
   * anchor has to be moved to the source the artifact was built from.
   */
  | "generated-ref"
  /** `@declared` claimed, and no declaration of that name is in the file. */
  | "missing-declaration"
  /** `@used` claimed, and every occurrence is the declaration itself. */
  | "unused-symbol"
  /** A symbol a box lists as part of a concept, whose body shows no trace of it. */
  | "unsupported-member"
  /** A route anchor whose literal is no longer served by the file or its imports. */
  | "missing-route"
  /**
   * A number written on a box label that the code it points at no longer uses.
   *
   * The only finding here whose subject is the *picture* rather than an anchor.
   * Every other one asks whether a ref still resolves; this one asks whether the
   * text a person reads off the diagram is still true (#142). Refutable for the
   * same reason `missing-route` is: the numeric literals in a file are
   * enumerable, so not finding one is proof rather than absence of evidence.
   */
  | "stale-number"
  /**
   * A `closed` box that something outside reaches into.
   *
   * The only box finding whose evidence is a file the box does not name: every
   * other one is about the anchor going stale, this one is about somebody else's
   * import. So the detail names the offending file and line rather than the box.
   */
  | "open-box"
  /**
   * A board that claimed to be complete about a directory and is not.
   *
   * The only finding here that is not about a box at all: `node` is the string
   * `"board"`, because the claim lives on the title element and the thing that
   * is wrong is the picture rather than any one anchor in it. Also the only one
   * a caller can hit by writing a claim that could never fail -- see
   * `checkDrift`, which refuses an unfalsifiable scope with this same kind.
   */
  | "incomplete-board"
  /**
   * A `handles` box whose routine does not dispatch on the cases it lists.
   *
   * Refutable on the footing `@holds` stands on rather than `@calls`': the arms
   * of a dispatch are enumerable from the text, so a case that is not among
   * them is genuinely absent. Both directions are reported under this one kind
   * -- a case the code names and the box does not, and a case the box names and
   * the code has no arm for -- because both mean the same thing to a reader:
   * the picture and the dispatch disagree, and here is the line.
   */
  | "mishandled-box";

export interface DriftFinding {
  /** Node id, as edges and edit_diagram refer to it. */
  node: string;
  label: string;
  /** The ref as written, so a caller can find and fix it. */
  ref: string;
  kind: DriftKind;
  /** `recorded` refs were declared outright; `inferred` were read off a label. */
  provenance: Provenance;
  detail: string;
}

/**
 * What can be said about one arrow.
 *
 * `broken-chain` is a `via` arrow whose named route stopped holding. Still a
 * finding, and for the same reason `backwards-edge` is: somebody wrote the route
 * down, and a hop that stopped holding is that claim being contradicted.
 *
 * `backwards-edge` is the only member that means **wrong** rather than *worth a
 * look*, and it is reachable only from a `needs` claim on a `built` arrow --
 * because that is the only claim with a direction, and so the only one with an
 * opposite to find.
 *
 * `unsupported-edge` no longer appears on a `built` arrow at all (#133). On one
 * it was the check reporting that it had found nothing, which is not a fact
 * about the diagram; that is `UnconfirmedEdge` now. It survives here for
 * `planned` arrows, where absence is the news the board asked for -- the
 * connection you drew has not landed yet -- and it reaches the report as a
 * `WorkItem`, never as drift.
 *
 * `built-backwards` is that arrow's other answer, and it is `planned`-only for
 * the mirror-image reason (#124). Promotion asks whether the two ends are
 * connected, which has no direction, so a dependency built the opposite way to
 * the plan corroborates the arrow and promotes it -- the board reporting the
 * plan as done on the strength of code that does the reverse. It reaches the
 * report as a `WorkItem` too: the work is genuinely not done, and a plan must
 * never fail a build.
 */
export type EdgeFindingKind =
  | "unsupported-edge"
  | "broken-chain"
  | "backwards-edge"
  | "built-backwards"
  /**
   * A `takes` or `returns` arrow whose signature does not name the type (#169).
   *
   * The second member here that means **wrong** rather than *worth a look*, and
   * admitted on the same grounds as `backwards-edge`: a function's parameters
   * and return type can be enumerated, so a type absent from both is genuinely
   * absent rather than merely unfound. `signature.ts` refuses to answer at all
   * on any signature where that stops holding -- a type alias, a renamed import
   * -- because the cost of being wrong here is the tool telling somebody their
   * correct diagram is wrong.
   */
  | "signature-absent"
  /**
   * A `holds` arrow whose field list does not name the type (#188).
   *
   * The third member that means **wrong** rather than *worth a look*, admitted
   * on the same grounds as `signature-absent`: a type's fields can be listed in
   * full, so a type absent from all of them is genuinely absent rather than
   * merely unfound. `holds.ts` refuses to answer at all wherever that stops
   * holding -- an alias, a quoted annotation, a macro-generated body -- because
   * the cost of being wrong is telling somebody their correct diagram is wrong,
   * which is the failure this word was added to remove.
   */
  | "holds-absent"
  /**
   * A `builds` arrow whose construction runs the other way (#199).
   *
   * The fourth member that means **wrong**, and the only one of the four that
   * rests on a presence rather than an absence. Finding the construction at
   * the far end, and only there, is proof the arrow is drawn backwards. Same
   * footing as `backwards-edge`. `builds-refuted` below is the absence beside
   * it, and it exists because #360 settled what the word means.
   */
  | "builds-backwards"
  /**
   * A `builds` arrow whose routine creates none of the head's type (#362).
   *
   * Once "never, and never will be", on the grounds that a routine can get a
   * `T` from a factory. #360 settled that this is not what the word means: "A
   * builds B" is A's own body creating the B, by writing it or by calling B's
   * own constructor, and a B handed back by something else is not building it.
   * Under that reading an absence is readable from the body, like `holds`.
   *
   * What is left is every way a body creates a B without writing its name --
   * an alias, `this.constructor`, a subclass, an object literal passing for an
   * interface -- and `constructs.ts` withholds on each of them. The detail says
   * what the routine creates instead, because that is where the arrow belonged.
   */
  | "builds-refuted"
  /**
   * A `calls` arrow whose call runs the other way (#189).
   *
   * The fifth member that means **wrong**, resting on a presence rather than
   * an absence: a routine that never writes `b()` can still reach `b` through
   * a callback, a trait object or a dispatch table, so not finding the call
   * proves nothing on its own; finding it at the far end, and only there, is
   * proof the arrow is drawn backwards. Same footing as `builds-backwards`.
   *
   * There is no `calls-absent` beside it, but `calls-refuted` is -- see its
   * own doc for why that is a different question with a different footing,
   * not the word this one used to say could never exist (#233).
   *
   * This is the one the engine has been missing longest. Backwards-arrow
   * detection is the highest-value thing here -- it is the entire argument for
   * `needs` in `needs.ts` -- and until #189 it did not cover the most common
   * edge on any diagram.
   */
  | "calls-backwards"
  /**
   * A `calls` arrow into a routine whose entire call set was enumerated and
   * does not reach it (#233).
   *
   * `calls-backwards` above rests on finding the call running the other way.
   * This rests on a different reader closing off every alternative instead:
   * `callSitesIn`'s tier-2 receiver resolver can read some function bodies
   * completely enough to enumerate every call they make, and when it can,
   * "not among them" is a fact rather than a guess -- the same shift from
   * presence to absence `signature-absent`/`holds-absent` made for their own
   * words, except this reader had to earn the closure itself first
   * (docs/claim-vocabulary.md items 12-15) rather than reading it off a
   * declaration already sitting in the text.
   *
   * ts/tsx only, and only when every placed call site's receiver resolved to
   * a concrete type: an interface or an abstract class can agree with a
   * wrong placement, because the method actually reached at runtime can live
   * on a different class than the declared one names, so a site like that
   * withholds the whole body's closure rather than let a doubt become an
   * accusation (item 14's own caveat).
   */
  | "calls-refuted"
  /**
   * A `calls` arrow whose routine does call into the far end's file, at a
   * routine the arrow does not name (#329).
   *
   * `calls-refuted`'s own reading, carried one step further. The closure is
   * the same and the licence is the same; what differs is that the closed
   * call set is not empty of the far *file* -- one call lands there, at
   * something else. That is the strongest thing this reader ever knows about
   * a wrong call arrow short of refuting it, and it used to be silence.
   *
   * #329 counted 44 arrows of this shape; that was before #328 wired the
   * compiler into the path the product runs, and on the planted boards today
   * it is 21. Three of them are two routines, which this catches. Fifteen
   * have a head that names a local, a loop counter or an interface --
   * nothing calls those, and `end-lacks-part` is the word for them, so
   * `closedBodyRefutes` leaves them alone.
   *
   * It says which routine, because that sentence is the fix. And it rests on
   * a name read at the *declaration*, never on the spelling at the call site:
   * `import { render as r }` makes `r()` a call to `render`, so a comparison
   * of spellings would call a correct arrow wrong. Where the far side's name
   * cannot be read -- a default import, a file nothing could open -- the
   * answer goes back to silence.
   */
  | "calls-wrong-routine"
  /**
   * An `accesses` arrow naming a member the type does not have (#213).
   *
   * The sixth member that means **wrong**, and it is read at the end of the
   * arrow the other five are not. `accesses` has two ends on two footings: the
   * routine end is a body and can only confirm, and the type end is a
   * declaration, so a member list is a closed region and a name absent from all
   * of it is genuinely absent. This finding is the type end alone.
   *
   * `accesses-not-read` beside it is the routine end, and it is a different
   * footing: not a member list, but a body with nothing in it called the
   * member (#255).
   *
   * What it buys is the case the word exists for: rename a field and every
   * diagram still naming the old one goes red, the turn the rename lands.
   */
  | "accesses-absent"
  /**
   * An `accesses` arrow from a routine that reads nothing called the member (#255).
   *
   * The routine end, which this file said for three releases could never say
   * wrong: not seeing a body read `width` is not evidence it does not, because
   * that needs every receiver's type. True of a body that contains `.width`
   * off something. Not true of one that contains no read of anything called
   * `width` -- a read of Config.width is written `something.width` whatever
   * `something` is -- provided every read in it has a `.name`: no
   * destructuring, spread, `c[k]`, `getattr` or macro.
   *
   * Two refusals the reader cannot make and this file does. A planned arrow
   * is never accused. And a function the routine calls that visibly reads the
   * member keeps it quiet: `draw --calls--> paint --accesses--> Config` is the
   * right board, and `draw --accesses--> Config` is that board drawn one level
   * too high rather than wrong. A call nobody could see into does not keep it
   * quiet; the red says how many there were.
   */
  | "accesses-not-read"
  /**
   * A `conforms` arrow whose base list does not name the type (#216).
   *
   * Refuted from an absence, the footing `holds-absent` stands on: a base list
   * is written in the declaration, so a base that is not in it is not a base.
   * There is no `conforms-backwards` beside it, and that is a decision rather
   * than a gap -- an arrow drawn from the base down to the subclass *is* this
   * finding, because the base's own declaration does not name the subclass. The
   * detail says so when the reader can see the reverse, so the row sends
   * somebody to turn the arrow round rather than to go looking for a base that
   * was never missing.
   *
   * Rust cannot produce this and must not. `impl Trait for Type` may sit in any
   * file in the crate, so an absence there is a fact about where the reader
   * looked; `conforms.ts` withholds with `region-is-the-crate` and the licence
   * grid carries the same `no` a second time.
   */
  | "conforms-absent"
  /**
   * A `calls` arrow whose routine does not call the other one, and does reach
   * it through a chain of calls (#reach).
   *
   * An **advisory**, and it exists because the alternative was a red on
   * correct code. `calls-refuted` fires when every call one routine makes was
   * read and none of them is the far end -- true, and not the whole truth
   * when one of those calls leads to the far end two hops later. Measured on
   * the corpus by `measure:reach`: of the pairs a compiler says really do
   * reach each other, 62 were being told their arrow was wrong -- 58
   * `refuted` and one `backwards` on TypeScript, 3 `refuted` on Python.
   *
   * A board like that is drawn one level too high, which is the reading
   * `@accesses` already gives the same shape (`accesses-not-read` stays quiet
   * when a called function does the reading). So the row says which route it
   * found and leaves the arrow standing: the author can draw the hop or leave
   * the arrow where it is, and neither answer is a mistake somebody has to be
   * accused of.
   */
  | "calls-one-level-up"
  /**
   * A `needs` arrow whose tail imports nothing that leads to the head, followed
   * through every file it does import (#323). Refutes from an absence, which
   * `needs` never did before: #308 made its reader find 99.8% of real imports,
   * so not finding one finally means something, and the walk rules out the
   * arrow drawn over files in between before anything is said.
   */
  | "needs-absent"
  /**
   * A `needs` arrow whose tail does not import the head and does reach it
   * through other files (#323) -- `calls-one-level-up`'s reading, for imports.
   * People draw `app -> database` meaning "depends on"; the row names the
   * files between and leaves the arrow standing.
   */
  | "needs-one-level-up"
  /**
   * A `@needs` arrow the tail reaches only through other files (#323), where
   * the language's measurement says no true import hides behind a chain.
   *
   * `needs-one-level-up` is the same shape reported rather than accused, and
   * which one a board gets is `licence.ts`'s indirect axis: Rust and
   * TypeScript leave nothing correct behind a chain, Python leaves six package
   * re-exports, so Python's arrows are told the route and left alone.
   */
  | "needs-indirect"
  /**
   * A `@calls` arrow whose tail never calls the head itself and reaches it
   * through other routines (2026-11-08): `calls-one-level-up`'s reading, made
   * an accusation. A plain arrow means a direct call, and an arrow drawn one
   * level too high claims one that does not exist.
   *
   * Only where the direct call is ruled out: every call the tail makes was
   * read and placed, and none is the head (`refuted`, `wrong-routine`, or
   * the same closed reading asked after a call the other way). An open body
   * keeps `calls-one-level-up`, a note. The red names the hops, because
   * they are the fix: draw them, or mark the arrow a summary with `via`.
   */
  | "calls-indirect"
  /**
   * An arrow whose end is the wrong kind of thing for its claim (#297):
   * `@feeds` from a struct, `@holds` from a function, `@takes` into a class.
   *
   * Wrong, and on a footing none of the others stand on. They read what an
   * end says -- its fields, its signature, its calls. This reads whether it
   * has fields or a signature at all, which is the shape of the declaration
   * rather than its contents, and it is asked only after the claim's own
   * reader found nothing to confirm. `parts.ts` carries the reading and the
   * per-language licence `measure:parts` earned it.
   */
  | "end-lacks-part";

/**
 * Every verdict word this engine can put in a report, as data (#116).
 *
 * A reader of a report -- the board page above all -- grades findings by kind,
 * and it is compiled separately and shipped as a built bundle, so it can be
 * older than the engine answering it. When it is, a kind it has no branch for
 * lands in whatever bucket its arithmetic leaves over, and a red finding is
 * shown as an amber one with nothing anywhere saying so.
 *
 * So the report carries the list, and a reader can compare it against the words
 * it knows and say "I am out of date" instead of guessing. `satisfies` and the
 * exhaustiveness check below make adding a kind to either union without adding
 * it here a compile error, which is the only reason this list can be trusted.
 */
export const DRIFT_KINDS = [
  "missing-file",
  "missing-symbol",
  "unresolvable-ref",
  "empty-ref",
  "generated-ref",
  "missing-declaration",
  "unused-symbol",
  "unsupported-member",
  "missing-route",
  "stale-number",
  "open-box",
  "incomplete-board",
  "mishandled-box",
] as const satisfies readonly DriftKind[];

export const EDGE_FINDING_KINDS = [
  "unsupported-edge",
  "broken-chain",
  "backwards-edge",
  "built-backwards",
  "signature-absent",
  "holds-absent",
  "builds-backwards",
  "builds-refuted",
  "calls-backwards",
  "calls-refuted",
  "calls-wrong-routine",
  "accesses-absent",
  "accesses-not-read",
  "conforms-absent",
  "calls-one-level-up",
  "calls-indirect",
  "end-lacks-part",
  "needs-absent",
  "needs-one-level-up",
  "needs-indirect",
] as const satisfies readonly EdgeFindingKind[];

/**
 * The edge verdicts that mean **wrong**, and the ones that mean *worth a look*.
 *
 * Split here, in the engine, because it was split in four places outside it: the
 * CLI, the board page, the generative probe and the summary each kept a copy,
 * and a copy is a list that goes stale silently. It did. `accesses-absent`
 * shipped at #213 into the board page and into neither the CLI nor the probe --
 * so for three days a refuted member arrow printed amber in the terminal, red in
 * the browser, and was counted among the arrows nothing corroborated by the one
 * script whose job is to notice that.
 *
 * The two lists are exhaustive over `EdgeFindingKind` and the check below is a
 * compile error, not a test: a tenth word's verdict does not build until
 * somebody says which of the two it is. That is the guarantee `licence.ts` gets
 * from `relations`, and the only kind that survives somebody in a hurry.
 *
 * They are not all the same shape. `signature-absent`, `holds-absent`,
 * `accesses-absent`, `accesses-not-read`, `conforms-absent`, `builds-refuted` and `calls-refuted` refute from an
 * absence; `backwards-edge`, `builds-backwards` and `calls-backwards` from a
 * presence. What the list is about is neither: it is whether somebody is
 * being told their diagram is wrong.
 */
export const ACCUSING_EDGE_KINDS = [
  "backwards-edge",
  "signature-absent",
  "holds-absent",
  "builds-backwards",
  "builds-refuted",
  "calls-backwards",
  "calls-refuted",
  "calls-wrong-routine",
  "accesses-absent",
  "accesses-not-read",
  "conforms-absent",
  "end-lacks-part",
  "needs-absent",
  "needs-indirect",
  "calls-indirect",
] as const satisfies readonly EdgeFindingKind[];

/** The rest: an observation about an arrow, never an accusation about one. */
export const ADVISORY_EDGE_KINDS = [
  "unsupported-edge",
  "broken-chain",
  "built-backwards",
  "calls-one-level-up",
  "needs-one-level-up",
] as const satisfies readonly EdgeFindingKind[];

/** Whether a verdict says the diagram is wrong rather than worth a look. */
export function accuses(kind: string): boolean {
  return (ACCUSING_EDGE_KINDS as readonly string[]).includes(kind);
}

/*
 * The half `satisfies` cannot do: it proves every listed word is a real kind,
 * not that every real kind is listed. Add one to a union and forget the array,
 * and `never` stops being assignable here.
 */
const _everyEdgeKindIsSorted: never =
  undefined as unknown as Exclude<
    EdgeFindingKind,
    (typeof ACCUSING_EDGE_KINDS)[number] | (typeof ADVISORY_EDGE_KINDS)[number]
  >;
void _everyEdgeKindIsSorted;


const _everyKindIsListed: never =
  undefined as unknown as Exclude<
    DriftKind | EdgeFindingKind,
    (typeof DRIFT_KINDS)[number] | (typeof EDGE_FINDING_KINDS)[number]
  >;
void _everyKindIsListed;

export interface EdgeDriftFinding {
  from: string;
  to: string;
  fromLabel: string;
  toLabel: string;
  fromRef: string;
  toRef: string;
  /**
   * `from -> to` in node ids -- the arrow as the canvas and edit_diagram know
   * it. `from`/`to` above are file paths, which name the *evidence*; this names
   * the *element*, so a caller can reveal or edit the arrow the finding is
   * about. Same shape a WorkItem or Promotion uses for an edge.
   */
  node: string;
  kind: EdgeFindingKind;
  detail: string;
  /**
   * The way the code really goes, ends included, on a finding that says an
   * arrow drawn as one step takes several (#375): routines for `calls`, files
   * for `needs`. One field for every word with that reading, so whoever tells
   * the author -- the draw-time result above all -- names the route without
   * knowing which word found it or parsing a sentence back apart.
   */
  route?: string[];
}

/**
 * A `planned` claim the code has not caught up with yet. Detected identically to
 * a regression -- the anchor does not resolve -- and reported as the opposite
 * thing, because the board said it was describing the future.
 *
 * Kept out of `findings` on purpose: `clean` and the CLI's exit code drive CI,
 * and a build must not fail because somebody sketched next week's work.
 */
export interface WorkItem {
  /** Node id, or `from -> to` when the claim is a connection rather than a box. */
  node: string;
  label: string;
  /** Absent for an edge, where the claim is the connection and not one anchor. */
  ref?: string;
  /**
   * Why it is not there yet -- the same distinctions the checks already draw.
   *
   * `backwards-edge` cannot appear here, and the reason is a rule rather than an
   * accident: the wrong verdict is gated on `built`, so a `planned` arrow never
   * reaches it. Sketching a dependency that currently runs the other way is a
   * thing people do on purpose, and being accused of it is not useful.
   *
   * `built-backwards` is the near neighbour that can, and it is not that
   * accusation (#124). It says what the code does -- these two are connected,
   * the other way round -- and draws no conclusion about who is wrong, because
   * the sketch-an-inversion case and the built-it-backwards case are
   * indistinguishable from here and always will be. What it does establish is
   * that the plan has not landed, which is the one thing the old answer got
   * wrong: the arrow was promoted, and the board said the work was done.
   */
  kind: DriftKind | EdgeFindingKind;
  detail: string;
}

/**
 * A `planned` claim that now resolves: the work landed and the board has not
 * been told. The only signal here that is good news, and the reason it is worth
 * recording state at all -- nothing else notices progress.
 */
export interface Promotion {
  node: string;
  label: string;
  /** Absent for an edge promotion, where the claim is the connection itself. */
  ref?: string;
  detail: string;
  /**
   * The claim this promotion just made checkable, when the promoted thing
   * carried one.
   *
   * A promotion and the first verdict on a claim were two runs apart, and read
   * back to back they looked like the tool changing its mind: "built now" this
   * turn, "drawn backwards" the next. They were not in conflict -- the promotion
   * established that the connection exists, never which way it runs -- but only
   * a report that says so could be read that way (#123). Carried here so the
   * sentence announcing the promotion can name what it did *not* settle.
   *
   * True of `feeds` and no longer of `needs` (#124). A `needs` arrow's direction
   * is read before the promotion is offered now, so it arrives with nothing
   * outstanding: the pair of runs that disagreed cannot occur, and the promotion
   * a reader sees is one the direction check already let through. Still carried
   * for both, because a caller that stops naming the word loses the ability to
   * tell a promoted claim from a promoted arrow with none.
   */
  claim?: ArrowClaim;
}

/**
 * A box that was on the committed board, is not on it now, and whose code is
 * still there. Deleting a box is how you silence every other check about it, so
 * this is the one finding that comes from what the diagram *stopped* saying.
 *
 * Uncommitted only. Committing the board is the "yes, I meant it" act, which is
 * why this needs no mute of its own -- and why CI can never trip it: a fresh
 * checkout has nothing uncommitted to find.
 */
export interface DeletedClaimFinding {
  node: string;
  label: string;
  ref: string;
  kind: "deleted-claim";
  detail: string;
}

/**
 * The same board as last committed, injected so the check is testable without
 * shelling out. `undefined` means there is nothing to compare against -- no git,
 * the board is untracked, or it has not been touched since the last commit --
 * and every one of those is silence rather than an error.
 */
export interface BoardBaseline {
  committed(): BoardFile | undefined;
}

/**
 * A generated box with no anchor at all, named so it can be fixed.
 *
 * `skippedWhy` already counts these, and a count is what the per-turn notice
 * should say: nagging about coverage every turn is how a check gets switched
 * off. But a count cannot be acted on. Nobody is going to open a 33-box board
 * and diff it against the report by eye, and the measured evidence is that
 * nobody annotates by hand at all -- every ref in this repo was written by a
 * tool.
 *
 * So the on-demand channel names them, and `/annotate-diagram` reads the list to
 * propose an anchor per box for a human to approve. The label is carried
 * because it is the only evidence of what the box meant.
 */
export interface UnannotatedFinding {
  /** Node id, as `create_diagram` and `edit_diagram` refer to it. */
  node: string;
  label: string;
}

/**
 * A code file the diagram's own boxes import, that no box covers.
 *
 * The other direction of drift: not "the board claims something false" but "the
 * board leaves something out". Only ever a suggestion -- whether a module
 * deserves a box is a judgement about what is worth showing, and a diagram that
 * drew everything would be a file listing.
 */
export interface UnrepresentedFinding {
  /** Repo-relative path of the file no box covers. */
  file: string;
  /** The board's own ref'd files that import it, which is why it is a candidate. */
  importedBy: string[];
  /**
   * The board's own ref'd files that *this* file imports, set only when nothing
   * on the board imports it back.
   *
   * An entry point -- a CLI, a hook, a test -- is imported by nothing, so the
   * `importedBy` direction can never see it however complete the board gets.
   * That is not a gap in the ranking, it is the shape of the import graph, and
   * it is why a board can be every-box-anchored and still be missing a whole
   * surface. Empty `importedBy` and a populated `imports` is that case.
   */
  imports?: string[];
}

/**
 * An arrow nothing read, named rather than only counted.
 *
 * `edgesSkippedWhy` already says how many went unread and why, and a reason
 * without a subject cannot be acted on: a board reporting "4 arrows skipped: an
 * end is marked external" gives a reader no way to learn *which* four, short of
 * opening this file. That is the same argument `unannotated` won for boxes, and
 * arrows simply never got the same treatment.
 *
 * It catches nothing on its own. Silence here had two meanings -- "this agreed
 * with the code" and "nobody looked" -- and from outside the tool they were
 * indistinguishable. This separates them, and then a human decides.
 *
 * Unlike `unannotated` and `unrepresented` this is not gated on `coverage`.
 * Those two go looking for something; this only writes down a decision the
 * check has already made, so gating it would buy nothing and would leave
 * `--details` -- the flag whose entire job is saying what was not read --
 * unable to answer its own question.
 */
export interface UnreadEdgeFinding {
  /** Node ids, as `edit_diagram` refers to them. */
  from: string;
  to: string;
  /** Box labels: what a reader recognises on the board. Falls back to the id. */
  fromLabel: string;
  toLabel: string;
  /** The arrow's own label, when it carries one. */
  label?: string;
  reason: EdgeSkipReason;
}

/*
 * A `doorAnchor` suggestion was built here and removed, and the reason is worth
 * keeping (#272). It named the one routine in the code end's file that touches
 * the outside world, so an author could anchor an external box in one edit.
 *
 * Run against `docs/diagrams/example.excalidraw` it suggested
 * `src/mcp/server.ts#steerExistingBoard` for the box standing for
 * `board.excalidraw` -- and that routine's door is `fetch`, the **network**. The
 * file's real door is `board-file.ts#writeBoard`, in another module the
 * suggestion never looked at. So it offered a network door for a file box, on
 * three of that board's four arrows.
 *
 * Which outside thing a box stands for is the author's statement. A checker that
 * guesses it is inventing the claim it then checks, and an author who took the
 * suggestion would get a confirmation resting on the wrong code. Anchoring stays
 * the author's job; what this file does is check an anchor once it is there.
 */

/**
 * Why an arrow the check *did* read came back unconfirmed.
 *
 * Three, and the difference between them is how much the silence is worth.
 *
 * - `no-call-either-way` is a question with an answer: both ends name something
 *   with a body, both bodies were read, and neither reaches the other. The
 *   sharpest "nothing found" this engine can produce.
 * - `an-end-is-data` is a question that was never the right one. A struct, a
 *   static or a field has no body that calls anything, so a call search over it
 *   answers about the wrong thing. The declarations either end stands in are
 *   read before this word is used (#144), so what is left is an arrow with no
 *   evidence in a body *or* a signature -- and the fix is on the board, not in
 *   the code: anchor that end at file level, unless the other end is in that
 *   same file, where file level is `ends-in-one-file` and checks nothing.
 * - `nothing-connects-them` is the file-level channels coming up empty: no
 *   import either way, no shared importer, no shared route, nothing in the code
 *   graph.
 * - `claim-not-checked` is the one that is not about the code at all. The
 *   arrow carries a claim, that claim's own reader declined, and nothing
 *   else here is entitled to answer for it.
 */
export type EdgeUnconfirmedReason =
  | "no-call-either-way"
  | "an-end-is-data"
  | "nothing-connects-them"
  /**
   * A claimed arrow whose own claim could not be read (#304).
   *
   * The three above are the plain channels reporting what they searched for
   * and did not find. This one is a refusal to search: `@needs` means a direct
   * import and `@calls` means a call, so an import the other way, a file that
   * imports both ends, or a call two hops out is evidence for neither. Before
   * this reason existed such an arrow fell through to those channels and came
   * back green -- 43 false claims on `bench:planted`, the worst of them a
   * `@needs` between two files where neither imports the other, confirmed
   * because a third file imported both.
   *
   * So a claim decides its own arrow or nothing does. The channels stay
   * exactly as they were for an arrow that claims nothing, which is what they
   * were built for.
   */
  | "claim-not-checked"
  /**
   * A `@feeds` arrow where the only flow found runs the other way.
   *
   * The most specific thing this engine can say about an arrow without
   * accusing anybody. It is *not* a refutation and never will be: the search
   * reads two shapes of dataflow in the files that can see both ends, so a
   * forward flow through a callback or a struct field is a miss, not a
   * disproof. What it is, is a named line somebody can go and read -- which is
   * more use than a colour.
   */
  | "feeds-runs-the-other-way"
  /**
   * A `takes` or `returns` arrow whose type is in the *other* half of the
   * signature (#169).
   *
   * Not a refutation, and the strongest thing here that is not one: it rests on
   * a name that was found rather than on one that was missing. The type is
   * there, so the relationship the arrow draws is real -- it is the position
   * that is wrong, which usually means the arrow is drawn the other way round.
   * Kept out of `findings` because "your arrow points the wrong way for this
   * word" is a thing a reader should look at and decide, not a thing that fails
   * a build.
   */
  | "signature-other-half"
  /**
   * A red the compiler withdrew (#393): the reader found nothing written, and
   * the compiler says the code does what the arrow says.
   *
   * Not a confirmation, although it very nearly is one. The words that could
   * turn this green on the compiler's word are their own changes (#397,
   * #398), each measured for what it would confirm wrongly; until then the
   * gate's job is only that the arrow is not called wrong.
   */
  | "compiler-says-it-does"
  /**
   * A red withheld (#416): the compiler was asked the one question it rests
   * on and could not settle it -- no answer, an alias it did not open, a type
   * with a part that could be anything. The detail names the question and
   * what came back. Not "the code leaves it out": in 13 of the 14 bench
   * arrows #410 read under the old reason, the code wrote it.
   */
  | "compiler-could-not-say"
  /**
   * A red withheld (#393): "doesn't" rested on something the code does not
   * write down -- a field with no type, a parameter typed by its variable, a
   * generic, a base list nobody wrote, an import the reader could not place --
   * and no compiler was there to ask. #373 found 58 correct arrows called
   * wrong on exactly that footing.
   */
  | "rests-on-unwritten";

/**
 * Why an arrow came back unconfirmed, in words -- the one place they are written.
 *
 * There are two surfaces now and there were nearly two vocabularies. The CLI's
 * `--details` audit has said these sentences since #133; `create_diagram` says
 * them at draw time as of #145, which is the same fact told to the author while
 * they can still act on it. An author who saw both would otherwise have to work
 * out that "an end names data" and whatever the tool had invented were the same
 * finding, which is the exact confusion `summary.ts` exists to have ended for
 * the "what was checked" sentence.
 *
 * Typed as a total record on purpose: a fifth reason word cannot be added to
 * the union without this file being made to say what it means in English.
 *
 * The second and fourth carry an instruction, because they are the two a reader
 * can act on -- and acting on the second turns an unconfirmable arrow into a
 * checkable one, which nothing else here can offer.
 */
export const UNCONFIRMED_WORDS: Record<EdgeUnconfirmedReason, string> = {
  "no-call-either-way": "nothing calls the other, either way",
  "an-end-is-data": "an end names data, not something that runs — anchor that end at file level, or at the routine that uses it when both are in one file",
  "nothing-connects-them": "no import, shared importer or shared route connects them",
  "claim-not-checked": "the claim's own check could not answer, and nothing looser may answer for it",
  "feeds-runs-the-other-way": "the only flow found runs the other way",
  "signature-other-half": "the type is in the other half of the signature — the arrow may be the wrong way round",
  "compiler-says-it-does": "the code does not write it down, and the compiler says the code does what the arrow says",
  "compiler-could-not-say": "the compiler was asked the one thing this depends on and could not settle it",
  "rests-on-unwritten": "the code does not write down the one thing this depends on, and no compiler was running to ask",
};

/**
 * Why the tail's call list could not be closed, in words (#324).
 *
 * The sentence an arrow says when it found no call and could not prove there
 * is none. Written for somebody holding a board rather than reading this file:
 * every one of these is the end of "we could not finish checking because…",
 * so they name what got in the way and never the internal that raised it.
 *
 * A total record, for the reason `UNCONFIRMED_WORDS` is one: a reason word
 * cannot be added to `CallsNotClosed` without this file being made to say what
 * it means in English.
 */
export const NOT_CLOSED_WORDS: Record<CallsNotClosed, string> = {
  unlicensed: "this language has not been measured for what a missing call proves",
  unreadable: "the calling file could not be read",
  "routine-not-found": "nothing in the calling file declares that routine",
  "abstract-receiver": "one call goes through an interface, so what it reaches is not fixed",
  overridden: "one call is to a method a subclass replaces, so it can run in the subclass instead",
  "reaches-the-file": "one call does reach that file, at a routine the arrow does not name "
    + "-- and the text does not say which one",
  computed: "one call picks its target at run time",
  dynamic: "the caller can reach a name that is nowhere in its text",
  receiver: "one call is on a value whose type the text does not give",
  unbound: "one call is on a name the file never says the origin of",
  "local-callee": "one call is on a value -- handed in, or built by other code -- so what it runs "
    + "is not in the text",
  ambiguous: "one call is on a name bound in two places at once",
  unplaced: "one call could not be traced to any file",
  elsewhere: "one call leads through a re-export that runs out",
  macro: "one call comes out of a macro",
  "same-name": "the compiler lists a call to something with that name, and does not say whose it is",
  "called-implicitly": "the arrow's end is a trait method the language can run without it being written "
    + "-- an operator, `?`, formatting, the end of a scope",
  named: "the caller names that routine without calling it, so it may hand it to something that does",
  inherits: "the class has a base, and one call is to another class's method -- which on one of these "
    + "is its own, inherited",
  "may-create": "no call is to the class, and the caller may still create one",
  "type-alias": "the arrow's end is a type alias -- a value of that type may be what is called, "
    + "or a literal may make one, and neither is written under the alias's name",
  "handed-to-a-runner": "the caller hands a function to code that runs it, so it reaches whatever that function reaches",
  "set-at-run-time": "one call is to something the code replaces while it runs, so what it calls is decided then",
  "tail-inherits": "the class takes code from a base or a trait that was not read, and that code may make the call",
  "tail-decorated": "a decorator or macro writes code into the class, and that code is not in the text",
  "tail-elsewhere": "the class has code written outside its own declaration -- in another file, or added later "
    + "-- that was not read",
};

export { lackingPhrase };

/** Where a claim's "not sure" answers are counted, for taking one back (#297). */
function withheldTallyOf(claims: ClaimTally, claim: ArrowClaim): Record<string, number> {
  const tallies: Record<ArrowClaim, Record<string, number>> = {
    needs: claims.needsWithheld,
    depends: claims.dependsWithheld,
    feeds: claims.feedsWithheld,
    takes: claims.signatureWithheld,
    returns: claims.signatureWithheld,
    holds: claims.holdsWithheld,
    conforms: claims.conformsWithheld,
    builds: claims.buildsWithheld,
    calls: claims.callsWithheld,
    accesses: claims.accessesWithheld,
  };
  return tallies[claim];
}

/** What the fix is, per part: where the arrow's end should be instead. */
const LACKING_FIX: Record<LackingEnd["part"], string> = {
  body: "Start the arrow at the function that does it",
  signature: "Point the arrow at the function whose parameters or return type name it "
    + "(a constructor or a method is that function, drawn as a box of its own)",
  result: "Start the arrow at the function that produces the value",
  fields: "Anchor that end at the type that has the field",
  bases: "Start the arrow at the type that declares the base",
  type: "Point that end at the type the claim is about",
  callable: "Point the arrow at the routine that is called",
  implementable: "Point that end at the trait or base type the claim is about",
};

/**
 * The red sentence for an end of the wrong kind (#297), led by the short
 * phrase the CLI and the board page print on the row: everything before the
 * first colon.
 */
export function lackingSentence(
  claim: ArrowClaim,
  lacking: LackingEnd,
  from: { label: string },
  to: { label: string },
): string {
  const side = lacking.end === "from" ? from : to;
  const which = lacking.end === "from" ? "start" : "end";
  return `${lacking.noun} ${PART_WORDS[lacking.part]}: `
    + `${side.label} is anchored at \`${lacking.name}\`, ${lacking.noun}, and @${claim} needs `
    + `${PART_NEEDED[lacking.part]} at the ${which} of the arrow. `
    + `${LACKING_FIX[lacking.part]}, or drop the claim.`;
}

/** How a red about a claim written this turn opens, kept when another red takes its place (#463). */
const FRESH = "a claim written this turn is already wrong: ";

/**
 * Which end each word's own reader reads, for the kind check asked behind a
 * red the gate withdrew (#463).
 *
 * A withdrawn red said "what I read here does not name the other end", and
 * the compiler could not settle it. Whether the *other* end is even the right
 * kind of thing is a question that reader never asked, and the text answers
 * it: `processSchema @takes ToJSONSchemaContext` is drawn from a function,
 * and `SmartRouter @conforms match` into a method.
 *
 * The end the reader read is left alone. The signature words read their
 * head's signature, and on a class they read its constructor; telling that
 * end it has no parameters would contradict the reader that just read them,
 * and "Config @takes Service" for a constructor that takes a Config is how
 * people draw it. So the question goes to the other end only.
 *
 * Only these four words. `@builds` reds are written and never withdrawn, and
 * whether a data end of `@calls`, `@feeds` or `@accesses` can run is a
 * compiler's question: a field holding a function is called all day long
 * (django's `self._middleware_chain`).
 */
const KIND_BEHIND_A_WITHDRAWN_RED: Partial<Record<ArrowClaim, "from" | "to">> = {
  takes: "from",
  returns: "from",
  holds: "to",
  conforms: "to",
};

/**
 * An arrow that was read and could not be corroborated.
 *
 * Deliberately not a finding (#133). Every channel here only ever *confirms*,
 * so failing to confirm is absence of evidence, and rendering absence as a
 * per-arrow verdict is how a board that claimed nothing arrived with fifteen
 * things to look at -- on the first Rust board an agent drew, 15 of 17 ambers
 * were arrows carrying a descriptive label and no claim at all. `claim.ts` only
 * admits a word once something can call it wrong; the converse now holds too,
 * and an arrow that asserts nothing checkable is counted rather than judged.
 *
 * Named and not merely counted, for the reason `unreadEdges` was: a number
 * nobody can act on is a number nobody reads. `--details` prints these; the
 * per-turn notice does not, `clean` does not include them, and no exit code
 * ever turns on one.
 */
/** One red put through the gate (#393). */
export interface GatedRed {
  /** The arrow, by node ids. */
  node: string;
  kind: EdgeFindingKind;
  /** Whether it was shown, and if not, why not. */
  outcome: "stands" | GateWithdrawn;
  /** Whether the red had a question for the compiler at all. */
  asked: boolean;
  /** Whether a compiler was there to ask. */
  referee: boolean;
  /** The compiler's answer in a sentence, when it gave one. */
  said?: string;
}

export interface UnconfirmedEdge {
  /** Node ids, as `edit_diagram` refers to them. */
  from: string;
  to: string;
  /** Box labels: what a reader recognises on the board. Falls back to the id. */
  fromLabel: string;
  toLabel: string;
  /** The arrow's own label, when it carries one -- often the whole relationship. */
  label?: string;
  reason: EdgeUnconfirmedReason;
  /** The engine's own sentence, including what to do about `an-end-is-data`. */
  detail: string;
}

/**
 * What one arrow check came to, as the recorder is told it.
 *
 * Three words instead of "a finding, or nothing", because "nothing" was two
 * different things wearing one shape: proved connected, and looked at and not
 * proved. Spelling the third one out is what lets the report keep it as a
 * number without it having to pass through `edges` on the way.
 */
type EdgeOutcome =
  | { kind: "confirmed" }
  /*
   * `rests` is required, and that is the gate's guarantee (#393): a verdict
   * that accuses cannot be filed without saying what it rests on, so a new
   * word cannot skip the compiler by forgetting to ask it. An advisory
   * finding carries one too and the gate never reads it.
   */
  | { kind: "finding"; finding: Omit<EdgeDriftFinding, "node">; rests: RedRests }
  | { kind: "unconfirmed"; reason: EdgeUnconfirmedReason; detail: string };

/**
 * Why a node was not checked. Kept apart from `excused`, which is a declaration
 * that there was nothing to check, and from `handDrawn`, which is a sketch.
 */
export type NodeSkipReason =
  | "no-ref"
  | "ref-outside-repo"
  /** An inferred anchor read off a label that names build output. */
  | "ref-generated"
  /** A directory or glob anchor with more entries than the cap allows reading. */
  | "anchor-too-large"
  /** A route anchor on a file that writes no route literals at all. */
  | "no-route-literals";

/**
 * Why an arrow was not checked. Eleven reasons, all of which used to arrive as a
 * single number -- so a reader could see that five arrows went unchecked without
 * any way to learn that two of them simply had not been snapped to their boxes.
 */
export type EdgeSkipReason =
  | "ends-not-bound"
  | "endpoint-missing"
  | "endpoint-external"
  | "endpoint-has-no-ref"
  | "endpoint-outside-repo"
  /**
   * An end points into build output, so there is no source there to read.
   *
   * Its own reason rather than `unlicensed-language`, which is what a
   * fingerprint file used to be counted as: `languageOf` has no answer for
   * `output-test-lib-lib_shared`, so an arrow onto one was reported as a
   * language this engine cannot read. That reads as a gap in the tool and sent
   * somebody looking for a Rust bug, when the arrow was pointing at a build
   * artifact and the box check has already said so (#166).
   */
  | "endpoint-generated"
  | "endpoint-file-missing"
  /**
   * An end's box names something its file does not have (#382): a symbol it
   * never mentions, an owner it never mentions, a malformed ref. The box check
   * reports which; the arrow is not judged, because a reader looking for a
   * name that is not there finds nothing and says so as though it looked.
   * Its own reason, not `endpoint-file-missing`: the file is there.
   */
  | "endpoint-not-found"
  | "directory-ref"
  /**
   * An end refs a glob, so it stands for a set of files rather than one.
   *
   * Its own reason rather than folded into `directory-ref`, because a glob is
   * narrower than the directory it lists and the reader who wrote `*.ts` should
   * see their own words back. Both mean the same thing to the channels: the
   * two-file questions have no single pair to ask about.
   *
   * Before this existed a glob-anchored arrow was reported as
   * `endpoint-file-missing` -- `stat` was handed a path with a `*` in it and
   * answered "missing", so the one reason that means *your code has been
   * deleted* was spent on a ref shape the README documents as legal.
   */
  | "glob-ref"
  /**
   * Both ends are in one file and at least one of them is the whole file (#280).
   *
   * An arrow from `lib.rs#accept` to a box anchored at `lib.rs` describes
   * something two things inside that file do, with one end drawn at the file's
   * altitude. The file-level channels have no pair of files to ask about, and
   * asked anyway they confirmed on any importer of that file.
   */
  | "ends-in-one-file"
  /**
   * Neither endpoint's language has a measured licence, so no reader here has
   * earned an opinion about it. Called `not-ts-or-js` until Rust arrived: that
   * name was a description of one regex rather than of what the engine can
   * read, and it went on being printed over a language `licence.ts` had
   * measured and `deps.ts` had a reader for.
   */
  | "unlicensed-language"
  /**
   * The language has a licence and this file is not the kind of file the
   * licence was measured over. Today that means one thing: a Rust file no
   * crate declares, whose `mod` and `crate::` paths have no root to resolve
   * against. The corpus left those out rather than netting them off, so a
   * channel that read one anyway would be confirming from a reader nobody
   * measured -- see `readerCanPlace` in `deps.ts`.
   */
  | "outside-licence"
  /** Both ends named a symbol, and neither one has a body that could be read. */
  | "no-function-body";

/** Counts by reason, with zeroes omitted so a caller can print what is there. */
export type SkipBreakdown<Reason extends string> = Partial<Record<Reason, number>>;

/**
 * What became of the `@declared` / `@used` claims on this board.
 *
 * Both weakenings are silent by design -- the anchor still gets the plain
 * mention check -- so without a count there would be no way to tell a claim
 * that held from one that was never evaluated.
 */
export interface AssertionTally {
  /** Assertions actually evaluated against a parsed file. */
  checked: number;
  /** The parse hit an error somewhere in the file, so the answer is worth less. */
  downgraded: number;
  /** No grammar for that file type. */
  unsupportedLanguage: number;
}

/**
 * A word written in a claim slot that the vocabulary does not have.
 *
 * Loud, and loud the turn it is written, for the reason `parseSymbol` is loud
 * about `@exported`: a claim that is not recognised is checked by nothing, and a
 * claim checked by nothing looks exactly like a claim that passed. The whitelist
 * only means something if falling off it makes a noise.
 */
export interface GarbledClaimFinding {
  /** Arrows, boxes and the board itself have different vocabularies, so the refusal differs too. */
  on: "arrow" | "box" | "board";
  /** What a reader sees on the canvas: a box's label, or `from → to` for an arrow. */
  label: string;
  /** The word as written, without the `@`. */
  written: string;
  detail: string;
  /**
   * Whose fault it is.
   *
   * `vocabulary` is the ordinary case: somebody wrote a word that is not a
   * claim. `older-build` is the board saying it was drawn by a newer diagramos
   * than the one reading it, which makes an unknown word far more likely to be
   * a claim added since than a typo (#181). Absent means `vocabulary`, so a
   * reader written before this existed is right about every board it has.
   */
  cause?: "vocabulary" | "older-build";
}

/**
 * Claims recorded on this board, and what became of them.
 *
 * A `needs` arrow is now the one thing on a board that can be called *wrong*, so
 * the count alone stopped being enough: what matters is how many of them were
 * actually held to that standard. Every arrow that carried the claim and got no
 * verdict is counted under the reason it got none.
 */
export interface ClaimTally {
  /** Boxes asserting that nothing outside their directory reaches inside it. */
  closed: number;
  /** Of those, how many were proved rather than merely not disproved. */
  closedHeld: number;
  /**
   * Imports from a test file into a `closed` box, which do not break the claim.
   *
   * Counted and shown rather than filtered out upstream, because an exclusion
   * you cannot see is one that rots. Renaming a file to `foo.test.ts` moves a
   * breach into this number in public; it does not make it disappear.
   */
  closedTestReaches: number;
  /** Boxes asserting what cases their routine dispatches on. */
  handles: number;
  /** Of those, how many were checked and agreed with the code. */
  handlesHeld: number;
  /**
   * Of those, how many got no verdict, and why.
   *
   * Counted rather than left silent for the reason the `needs` withheld list
   * exists: a claim that passed and a claim nothing read look identical in a
   * clean report, and only one of them means the diagram is being held to
   * anything. Writing `handles` is somebody asking a question out loud.
   */
  handlesWithheld: Array<{ label: string; why: HandlesWithheld; detail?: string }>;
  /**
   * Whether the board asserts it is complete about a directory. One or zero:
   * a board carries at most one such claim, on its title element.
   */
  complete: number;
  /**
   * Of those, how many were proved -- every module under the scope that the
   * board reaches turned out to have a box.
   *
   * `complete` minus this is not the number that failed. A claim the licence
   * could not read is neither held nor broken, and lands in `completeUnproven`.
   */
  completeHeld: number;
  /** Arrows asserting that the tail declares a dependency on the head. */
  needs: number;
  /** Arrows asserting that the tail's result goes into the head. */
  feeds: number;
  /** Arrows asserting that the head's parameters name the tail's type. */
  takes: number;
  /** Arrows asserting that the head's return type names the tail's type. */
  returns: number;
  /**
   * Of those, how many the signature actually said so.
   *
   * One number for both words: the question "is this board's typing being held
   * to anything" is one question, and splitting it would make a summary that
   * nobody can read the total off. Which word an individual arrow carried is on
   * the arrow.
   */
  signatureConfirmed: number;
  /**
   * Why the rest got no verdict, by reason.
   *
   * `absent` is not in here -- unlike `feeds`, an absence is a finding for these
   * two words, and it is in `edges` where a finding belongs. What lands here is
   * every reason `signature.ts` declined to look, and `aliased` is the one worth
   * watching: it is the refusal that exists because a name in a signature can
   * stand for something else, and it is the price of being allowed to refute at
   * all. Measured across this repository and rust-test it fired on 58 of 643
   * functions.
   */
  signatureWithheld: SkipBreakdown<SignatureWithheld | "misplaced" | EdgeSkipReason>;
  /** Arrows asserting that one of the tail's fields is of the head's type. */
  holds: number;
  /** Of those, how many a field list actually said so. */
  holdsConfirmed: number;
  /**
   * Why the rest got no verdict, by reason.
   *
   * `absent` is not in here for the reason it is not in `signatureWithheld`: an
   * absence is a finding for this word, and it belongs in `edges`. `quoted` is
   * the one worth watching -- 552 of Python's field lists in the corpus
   * `measure-holds.mts` runs over, every one of them a type written as a string
   * that no reader can see into. That is the number #195 and #198 are about.
   */
  holdsWithheld: SkipBreakdown<HoldsWithheld | EdgeSkipReason>;
  /** Arrows asserting that the tail makes one of the head's type. */
  builds: number;
  /** Of those, how many a routine actually made one. */
  buildsConfirmed: number;
  /**
   * Why the rest got no verdict, by reason.
   *
   * There is no `buildsWrong` and there will not be one: an absence here is not
   * a finding, so the only accusation is `builds-backwards` and it lands in
   * `edges`. `call-shaped` is the one worth watching -- it is every Python arrow,
   * because construction and calling are the same syntax there.
   */
  buildsWithheld: SkipBreakdown<ConstructsWithheld | EdgeSkipReason>;
  /** Arrows asserting that the tail calls the head. */
  calls: number;
  /** Of those, how many a call somebody can go and read. */
  callsConfirmed: number;
  /**
   * Why the rest got no verdict, by reason.
   *
   * There is no `callsWrong` and there will not be one: an absence here is not a
   * finding, so the only accusation is `calls-backwards` and it lands in
   * `edges`. Two are worth watching, and they are the two the measurement in
   * `measure-calls.mts` found dominate every language:
   *
   * - `receiver` -- `thing.render()`, where the text does not say what `thing`
   *   is. Dynamic dispatch, and the reason the corpus splits its population in
   *   two: 1,245 of the 1,995 receiver-written calls there could not be placed
   *   by the referee either.
   * - `unbound` -- the name is called and nothing in the file says where it came
   *   from. A wildcard import, a global, an ambient declaration. 255 of
   *   Python's 5,525 asks.
   */
  callsWithheld: SkipBreakdown<CallsWithheld | EdgeSkipReason>;
  /**
   * Why the tail's call list could not be closed, on arrows that found no
   * call either way, by reason (#324).
   *
   * Deliberately **not** folded into `callsWithheld`, although both are
   * "reasons nothing was said". They count different populations and mixing
   * them would make either one unreadable:
   *
   * - `callsWithheld` is the forward read refusing -- the question was never
   *   asked, and the arrow has no answer at all.
   * - This is the forward read succeeding and finding nothing, and then the
   *   second question (is the head *provably* not in the call set) falling
   *   short. The arrow has an answer, `absent`, and this is why that answer
   *   could not be sharpened into `calls-refuted`.
   *
   * So a number here is a candidate piece of work and a number there is a
   * different one. `unlicensed` is the odd one out and the reason to read
   * this per language: it is not a fact about the code but about what
   * `licence.ts` has measured, and one language carrying all of it means a
   * measurement to run rather than a reader to fix.
   */
  callsNotClosed: SkipBreakdown<CallsNotClosed>;
  /**
   * `@calls` arrows with a Rust tail that ended without an answer -- withheld,
   * or absent and not closed -- while no compiled crate was on hand (#357).
   *
   * Not a reason, a question for the caller: these are the arrows the Rust
   * compiler's own call list could settle, and `referee-live.ts` builds a
   * crate only when this is above zero.
   */
  callsCompilable: number;
  /**
   * `@calls` arrows with a TypeScript tail that ended without an answer at a
   * call of a value -- a function handed in, a computed callee, a method a
   * subclass replaces -- while no compiler was on hand (calls research
   * 2026-11). The compiler can say whether that value could be the head at
   * all (`calleeCanHold`), so `wouldHelp` starts one for these. Counted for
   * TypeScript only: a Python or Rust board with such a call has no question
   * a language server would answer, and must not start one for it.
   */
  callsTypeAskable: number;
  /**
   * `@builds` arrows with a Rust tail that rustc's body for the routine
   * could answer: every text rule would let it say "creates none" (#362), or
   * the text found no construction or stopped reading (#396). The same
   * question to the caller as `callsCompilable`, and
   * `referee-live.ts` adds the two.
   */
  buildsCompilable: number;
  /**
   * Python `@builds` arrows whose tail's call set `@calls`' reading could
   * not close (#362), by where it stopped. `wouldHelp` reads it the way it
   * reads `callsNotClosed`: a receiver is a question pyright can answer.
   */
  buildsNotClosed: SkipBreakdown<CallsNotClosed>;
  /**
   * `@builds` arrows left quiet because a class the tail creates has parents
   * nobody has yet asked the compiler about (#362's review): whether it is a
   * kind of the head is `ancestorsAt`'s question. `wouldHelp` reads it.
   */
  buildsUnsettled: number;
  /**
   * Arrows asserting that the tail reads a named member off the head's type.
   *
   * The one word here whose two ends stand on different footings, so its numbers
   * read differently from every other pair above. `accessesConfirmed` needs both
   * halves -- the type declares the member and the routine is seen reading it --
   * because the type declaring it is not evidence that this routine touches it,
   * and a green that any large type would earn is decoration.
   */
  accesses: number;
  /** Of those, how many a routine can be seen reading. */
  accessesConfirmed: number;
  /**
   * Why the rest got no verdict, by reason.
   *
   * `no-such-member` is not in here: that is the accusation and it belongs in
   * `edges`, the same way `holds-absent` does. What is in here includes the one
   * refusal that has no counterpart anywhere else in this file -- `inherited`.
   * A member list is a closed region only while the type has no parent, and a
   * type that extends another has members this reader never sees.
   */
  accessesWithheld: SkipBreakdown<AccessesWithheld | EdgeSkipReason>;
  /** Arrows asserting that the tail's declaration says it is one of the head. */
  conforms: number;
  /** Of those, how many a base list actually said so. */
  conformsConfirmed: number;
  /**
   * Why the rest got no verdict, by reason.
   *
   * `absent` is not in here -- that is the accusation and it belongs in `edges`,
   * the same way `holds-absent` does. Two of these are worth watching and they
   * are worth watching for opposite reasons:
   *
   * - `region-is-the-crate` is every Rust arrow that has no `impl` beside its
   *   type, and it is not a reader failing. It is the one refusal in this file
   *   that no measurement could ever remove, so it is reported in its own words
   *   rather than as a number nobody can act on.
   * - `computed-base` is `class A extends mixin(B)`. Rare -- 0 in 2,652 asks
   *   across the corpus after the reader learned to read type arguments -- and
   *   the price of refusing by default rather than guessing at an expression.
   */
  conformsWithheld: SkipBreakdown<ConformsWithheld | EdgeSkipReason>;
  /**
   * Of those, how many were confirmed by a flow somebody can go and read.
   *
   * There is no `feedsWrong` and there will not be one. `feeds` confirms only:
   * a value can reach the other end through a callback or a field no reader
   * follows, so not finding the flow is not evidence the arrow is wrong --
   * see `feeds.ts`.
   */
  feedsConfirmed: number;
  /**
   * Why the rest got no confirmation, by reason.
   *
   * Same two families as `needsWithheld` below, and the same argument for
   * showing it: a claim nobody could check and a claim that passed look
   * identical in a clean report. `absent` is in here too -- the search ran and
   * found no flow -- because to the person who wrote the claim "nothing found"
   * is one of the answers, not a different kind of silence.
   */
  feedsWithheld: SkipBreakdown<FeedsWithheld | "absent" | "reversed" | EdgeSkipReason>;
  /** Of those, how many got a direction verdict rather than a reason to stay quiet. */
  needsChecked: number;
  /**
   * Why the rest got none, by reason.
   *
   * Shown rather than swallowed. A claim that was never checked and a claim that
   * passed look identical in a clean report, and the difference is the whole
   * question of whether the diagram is being held to anything.
   *
   * Two families of reason share this map on purpose. A `NeedsWithheld` is
   * `checkNeeds` looking at the two files and declining to answer; an
   * `EdgeSkipReason` is the arrow never getting that far -- an end not snapped
   * to its box, an end with no ref. To the person who wrote the claim they are
   * one question with one answer, "why did nobody check this", so they are one
   * line with one count and the key says which.
   *
   * With edge checking on, every non-`planned` `needs` arrow lands in exactly
   * one of these or in `needsChecked`: there is no third place for a claim to
   * fall out of the walk unremarked, which is the whole point. `needs` itself
   * counts `planned` arrows too, so it is the larger number -- and the ones it
   * counts and this does not are in `plannedWithheld` below.
   */
  needsWithheld: SkipBreakdown<NeedsWithheld | EdgeSkipReason>;
  /** Arrows claiming `depends`: a dependency through any number of files (#323). */
  depends: number;
  /** Of those, how many got an answer rather than a reason to stay quiet. */
  dependsChecked: number;
  /** Why the rest got none, by reason -- `needsWithheld`'s argument, same word's reader. */
  dependsWithheld: SkipBreakdown<NeedsWithheld | EdgeSkipReason>;
  /**
   * The same fact about the claims on `planned` arrows: nobody could read them.
   *
   * Its own map rather than a share of the two above, because it answers a
   * different question. Those say *the live claims on this board went
   * unanswered*, which is news every time; this says *the plan has not been
   * reached yet*, which is the ordinary state of a plan and would print on
   * every run of a design session. Merged, a fresh sketch would open a notice
   * saying its own arrows were not checked, every turn, until the code landed
   * -- and a warning that is always on is one nobody reads.
   *
   * Said anyway, because the alternative was silence. A claim on a `planned`
   * arrow is a specification of what the dependency will be (#123), and the
   * rule since #113 is that a claim nothing could evaluate has to be visible,
   * since a quiet report reads as "checked, and fine". Those two were never
   * joined: a plan built at the wrong path left every arrow pointing at a file
   * that was not there, every one of them skipped in silence, and the board
   * reported no findings and exited 0 over a feature that existed under
   * another name.
   *
   * Only `EdgeSkipReason`, and that is the whole of it: every count in here
   * means the two files could not be read -- an end not snapped to its box, an
   * end whose file is not there yet, a language no reader is licensed for. A
   * `planned` arrow that *was* read is deliberately absent whatever the answer
   * turned out to be, because it got one, and what to do about it is the work
   * item rather than a number.
   *
   * This is a coverage statement and never an accusation. A `planned` arrow is
   * never wrong about today, and nothing here changes that.
   */
  plannedWithheld: SkipBreakdown<EdgeSkipReason>;
  /**
   * Arrows every reader withheld on whose end is a value nobody here could say
   * is callable or a type, because no compiler answered (#343).
   *
   * `ctx = makeContext()` at the head of an `@calls` is the shape: the text
   * cannot tell whether a context can be called, and the compiler can. On a
   * check with no referee this is what `wouldHelp` reads to decide one is
   * worth starting; on a check with one, it is what the compiler could not
   * settle either -- an `any`, an unresolved import.
   *
   * Also an `@accesses` arrow into a TypeScript type with a parent (#398):
   * whether it has the member is the compiler's question.
   */
  endsUnsettled: number;
}

/**
 * One import into a `closed` box, named in full.
 *
 * The summary finding names the worst offender and counts the rest; this is the
 * whole list, for the caller that wants to fix them rather than be told there
 * are twenty.
 */
export interface ClosedBreachFinding extends ClosedBreach {
  /** The box whose claim this breaks. */
  node: string;
  label: string;
}

/**
 * A `closed` box with no breach found and no right to say so.
 *
 * Not a failure and not a pass. The claim covers every file in the repository,
 * and these are the files that could not answer for themselves -- half-parsed,
 * reaching out at runtime, or in a language nobody measured. Reported as a gap,
 * because a green box resting on files nothing read is the failure this whole
 * tool is built to avoid.
 */
export interface ClosedUnprovenFinding {
  node: string;
  label: string;
  ref: string;
  /** The files that could not support a statement of absence. Empty when capped. */
  unread: string[];
  /** True when the walk hit its cap, so nothing at all was proved. */
  capped: boolean;
}

/** A door a `closed` box lists that nothing came through. Quiet note, never a failure. */
export interface ClosedUnusedDoorFinding {
  node: string;
  label: string;
  doors: string[];
}

/**
 * A module under a claimed-complete directory that no box on the board draws.
 *
 * The same fact `unrepresented` reports as a suggestion, reported as a
 * refutation because somebody claimed otherwise. `importedBy` and `imports`
 * carry the reason it counted as relevant at all -- it is connected to
 * something already on the board -- so the row can say why it is being named
 * rather than asserting the author should have wanted it.
 */
export interface UndrawnFinding {
  /** Repo-relative path of the module nothing draws. */
  file: string;
  /** Files already on the board that import it. Empty for an entry point. */
  importedBy: string[];
  /** Files already on the board that it imports. Only set for an entry point. */
  imports?: string[];
}

/**
 * A completeness claim nothing disproved and nothing could prove.
 *
 * "Found no missing module" and "could not look" are different sentences, and
 * a claim about every module under a directory holds only if every one of them
 * was read. A scope holding nothing the licence can read lands here rather than
 * in `completeHeld` -- the board is not wrong, it is unchecked. This is the
 * same stance `closedUnproven` takes and for the same reason.
 */
export interface CompleteUnprovenFinding {
  /** The directory the board claimed to be complete about. */
  about: string;
  /** Why it could not be answered, in words a reader can act on. */
  detail: string;
}

export interface DeletedEdgeFinding {
  from: string;
  to: string;
  fromLabel: string;
  toLabel: string;
  detail: string;
}

/** A routine that picks among written-down functions, and what the board leaves out. */
export interface PickedAtRunTime {
  /** The routine's node id. */
  node: string;
  label: string;
  /** The table it picks from, as its code writes it. */
  table: string;
  /** Every function the table holds. */
  names: string[];
  /** The ones no `calls` arrow from this box points at yet. */
  missing: string[];
}

export interface DriftReport {
  clean: boolean;
  findings: DriftFinding[];
  /**
   * Where the code behind a stale anchor went, when the repository can say so
   * without guessing. Empty unless a `trail` was supplied.
   *
   * Never part of `clean`, and never a finding of its own: every entry here is a
   * row in `findings` with an address attached. The finding is still the thing
   * that is wrong; this is the answer to the search it used to start. See
   * `follow.ts` for why only two channels are allowed to answer.
   */
  followed: FollowedRef[];
  /**
   * Files the board's neighbourhood imports but does not show. Empty unless
   * `coverage` was asked for: it is the one check here that suggests additions,
   * so it never runs on the per-turn path.
   */
  unrepresented: UnrepresentedFinding[];
  /**
   * Generated boxes carrying no anchor, named rather than only counted. Empty
   * unless `coverage` was asked for -- the same rule `unrepresented` follows,
   * and for the same reason: this is a suggestion, not a regression.
   */
  unannotated: UnannotatedFinding[];
  /** Boxes removed from the board while their code is still in the tree. */
  deleted: DeletedClaimFinding[];
  /** Arrows removed from the board while the code still supports them. */
  deletedEdges?: DeletedEdgeFinding[];
  /** `planned` claims the code has not reached yet. Never affects `clean`. */
  workItems: WorkItem[];
  /** `planned` claims that now hold, so the board can be advanced. Never affects `clean`. */
  promotions: Promotion[];
  /** Nodes that had something checkable. */
  checked: number;
  /** Generated nodes with no ref to check against. */
  skipped: number;
  /** The same number, split by reason, so silence can be told from coverage. */
  skippedWhy: SkipBreakdown<NodeSkipReason>;
  /** What became of any `@declared` / `@used` claims. All zeroes on a board with none. */
  assertions: AssertionTally;
  /** Claims carried by arrows and boxes. Recorded and shown; judged by nothing yet. */
  claims: ClaimTally;
  /** Claim words that are not in the vocabulary. Part of `clean`, because a typo is a defect. */
  garbledClaims: GarbledClaimFinding[];
  /** Every import into a `closed` box, in full. The summary of these is in `findings`. */
  closedBreaches: ClosedBreachFinding[];
  /** `closed` boxes nothing disproved and nothing could prove. Never affects `clean`. */
  closedUnproven: ClosedUnprovenFinding[];
  /** Doors listed on a `closed` box that nothing came through. Never affects `clean`. */
  closedUnusedDoors: ClosedUnusedDoorFinding[];
  /**
   * Every module a `complete` claim missed, in full. The summary is in `findings`.
   *
   * Empty on the overwhelming majority of boards, which claim nothing about
   * what they leave out.
   */
  undrawn: UndrawnFinding[];
  /** `complete` claims nothing disproved and nothing could prove. Never affects `clean`. */
  completeUnproven: CompleteUnprovenFinding[];
  /** Nodes not about this repo: an `external` node, or any node on a concept board. */
  excused: number;
  /** Hand-drawn nodes, ignored by design. */
  handDrawn: number;
  /** True when the board says it describes something other than this repository. */
  concept: boolean;
  /**
   * On a concept board, how many boxes point at a path that exists here, and
   * how many boxes it has. Absent when none do (#287): a board of this
   * project's code marked concept checks nothing, and nothing said so.
   */
  conceptAnchored?: number;
  conceptBoxes?: number;
  /**
   * Numbers on box labels read against the code, and numbers nobody could read.
   *
   * Counted for the reason every other coverage number here is: silence has to
   * mean "checked and held", never "there was nowhere to look". A claim on a
   * directory ref or in a language with no grammar lands in the second.
   */
  valuesChecked: number;
  valuesUnread: number;
  edges: EdgeDriftFinding[];
  /** Edges checked for corroboration. */
  edgesChecked: number;
  /** Edges skipped (directory refs, non-TS/JS, missing files, hand-drawn, refless). */
  edgesSkipped: number;
  /** The same number, split by reason. This is the one people ask about. */
  edgesSkippedWhy: SkipBreakdown<EdgeSkipReason>;
  /**
   * The same arrows again, named. Always populated: it records a decision
   * already taken rather than going looking, so there is nothing to defer.
   */
  unreadEdges: UnreadEdgeFinding[];
  /**
   * Unread arrows that could be checked if anchored at their door.
   *
   * An arrow touching an external box becomes checkable when that box is
   * anchored at the code that reaches it (its door). This counts how many
   * unread arrows meet the criteria: external end with no door ref, code at
   * the near end. Arrows with a person at one end or no code at either end
   * are excluded.
   */
  anchorableEdges?: number;
  /**
   * Arrows that were read and not corroborated: counted, named, never judged.
   *
   * The honest half of what amber used to say. "How much of this board is
   * actually verified" is a real question and this is the answer to it --
   * `edgesChecked` minus these is what came back confirmed.
   */
  unconfirmedEdges: UnconfirmedEdge[];
  /**
   * Routines on this board that pick a function at run time from a closed
   * list, drawn as one `calls` arrow to one of the choices (#375).
   *
   * Never a verdict: those arrows are reported exactly as before. This is the
   * list the draw-time result turns into "draw the choices", and an entry
   * goes away once the board has an arrow from the routine to each of them.
   * Absent when there is nothing to say.
   */
  pickedAtRunTime?: PickedAtRunTime[];
  /**
   * Every red the gate was asked about (#393), and what became of it: shown,
   * withdrawn on the compiler's word, or withheld for resting on what the code
   * does not write. The list a benchmark reads to name every catch the gate
   * gave up and the answer that gave it up.
   */
  gated: GatedRed[];
  /**
   * Count of arrows with fewer than two bound endpoints (dangling arrows).
   * These are incomplete strokes, not checked specifications.
   */
  strayArrows?: number;
  /**
   * Places the board file contradicts itself, and therefore cannot be trusted
   * to have told this check anything (#165).
   *
   * Deliberately not in `findings` and deliberately not part of `clean`, which
   * both mean "a claim on this board disagrees with the code". Nothing here is
   * about the code. It is the file being unreadable in a way that reads fine:
   * the board this was written for returned 34 nodes, 44 edges and a clean
   * check while rendering blank, because the read walks one direction of a
   * binding and the renderer walks the other.
   *
   * A caller must treat a non-empty list as invalidating the rest of this
   * report rather than as one more thing wrong with the diagram. `check-drift`
   * puts it with the boards it could not check, which is the nearest true
   * thing: this one could be checked and the answer means nothing.
   */
  damage: BindingFault[];
  /**
   * Every verdict word this engine could have used, whether or not it did.
   *
   * Not a finding: it is how a separately built reader tells "no finding of
   * that kind" from "I have never heard of that kind". The board page is built
   * ahead of time into `out/viewer` and nothing rebuilds it on a pull, so it
   * can be a release behind the engine it is talking to and look completely
   * normal being so (#116).
   */
  vocabulary: string[];
}

/**
 * Re-exported so every existing caller keeps importing it from here. It moved
 * to its own module when the import resolver grew big enough to need it too.
 */
export type { Workspace } from "./workspace";

/**
 * A label worth reading as a path: at least one slash and a file extension.
 * Deliberately strict -- `POST /api/file` and `Auth` both fail, which is the
 * point. It exists so diagrams drawn before `ref` are not invisible to drift.
 */
const PATH_LIKE = /^[\w@.-]+(?:\/[\w@.-]+)+\.\w{1,10}$/;

const REGEX_SPECIAL = /[.*+?^${}()|[\]\\]/g;

/**
 * Files a symbol may be looked for inside a directory anchor.
 *
 * All that is left of a regex that used to gate the arrow check too, and the
 * remaining two call sites are a text search rather than a parse -- so this is
 * narrower than what the engine can read, and the node-level mirror of the bug
 * the arrow check just had. Out of scope here, and named so the next reader
 * finds it rather than rediscovering it from a report.
 */
const TS_JS = /\.(ts|tsx|js|jsx|mjs|cjs)$/;

/**
 * Files the dependency reader has a measured licence for.
 *
 * Deliberately tied to `licence.ts` rather than to a second list: `closed` asks
 * whether *anything* in the repository reaches into a directory, and a walk
 * that only looked at TypeScript would report a green box over a Rust subsystem
 * it never opened. A file with no licence is not silence here -- `checkClosed`
 * records it as unread, which costs the claim its confirmation -- so what
 * belongs in this walk is exactly what can be read.
 */
function readableSource(name: string): boolean {
  return licenceFor(name) !== undefined;
}

/**
 * Which measured language a file is, or nothing at all.
 *
 * `readableSource` answers yes or no, and two questions here need the name:
 * which reader to hand a file's imports to, and whether the route channel --
 * measured against TypeScript routing and nothing else -- may speak about it.
 */
function licensedLanguage(name: string): string | undefined {
  return licenceFor(name)?.language;
}

/**
 * Splits `path#symbol`. Either half may be empty; the caller decides.
 *
 * `symbol` is the name as the code declares it: `money.rs#Money::new` is
 * `new`, the same as `money.rs#new` (#382, `writtenName`). Every reader in
 * this file gets its names from here, so none of them sees the owner and all
 * of them understand it. `owner` is what was written in front, for the box
 * check to make sure the file has it.
 */
export function parseRef(ref: string): { path: string; symbol?: string; owner?: string } {
  const hash = ref.indexOf("#");
  if (hash < 0) return { path: ref.trim() };
  const written = ref.slice(hash + 1).trim();
  if (!written) return { path: ref.slice(0, hash).trim() };
  const { name, owner } = writtenName(written);
  return { path: ref.slice(0, hash).trim(), symbol: name, ...(owner ? { owner } : {}) };
}

export function refFromLabel(label: string): string | undefined {
  const candidate = label.trim();
  return PATH_LIKE.test(candidate) ? candidate : undefined;
}

/**
 * Word-boundary match, not a parse. A rename shows up; a mention in a comment
 * counts as still present. That asymmetry is deliberate: a missed rename is
 * invisible, while a wrong "this is gone" costs trust in the whole check.
 */
export function mentions(source: string, symbol: string): boolean {
  return wholeName(symbol).test(source);
}

function lineNumbers(base: Omit<DriftFinding, "kind" | "detail">, file: string, lines: string): DriftFinding {
  return {
    ...base,
    kind: "unresolvable-ref",
    detail: `${base.ref} points at line numbers (${lines}), which go stale on any edit. `
      + `After # goes a name: ${file}#<function or type name>, or just ${file} for the whole file.`,
  };
}

type Inspection = DriftFinding | "ok" | { skip: NodeSkipReason };

/**
 * Box findings that mean a name was not found, so no arrow at that box can be
 * judged (#382). `missing-file` has its own arrow reason; `unused-symbol` and
 * the rest found the name and said something else about it.
 */
const UNFOUND_KINDS: ReadonlySet<string> = new Set(["missing-symbol", "unresolvable-ref", "missing-declaration"]);

/**
 * How many entries a directory or glob anchor will look at.
 *
 * Past this the anchor is skipped and counted rather than guessed at: a box
 * standing for a thousand-file directory is not making a checkable claim, and
 * reading them on every turn is not a per-turn budget.
 */
const ANCHOR_ENTRY_CAP = 50;

/**
 * A test file, by the conventions every JS project shares.
 *
 * Tests are the largest group of entry points in any repository and the least
 * drawable: `tests/engine-drift.test.ts` importing four boxes is the suite
 * doing its job, not a surface the diagram forgot. Left in, they were 12 of 20
 * rows on this repo's own board and would have buried the one row that
 * mattered -- which is how a suggestion gets switched off.
 */
const TEST_FILE = /(^|[\\/])(tests?|__tests__|spec)[\\/]|\.(test|spec)\.[^.]+$/;

/**
 * How many source files the coverage walk will visit before giving up.
 *
 * Past this it returns nothing rather than a prefix of the truth, which is the
 * same choice `filesIn` makes at its own cap: a partial answer to "what is the
 * board missing?" reads as a complete one and is worse than silence.
 */
const WALK_FILE_CAP = 2000;

/**
 * Every source file in the repository, for the one caller that needs to look
 * somewhere the board does not already point.
 *
 * This is a tree walk, which the rest of this file goes to some length to
 * avoid, so the distinction matters: a *ref* must never trigger a search,
 * because a ref is a model-authored string and a search driven by one is an
 * arbitrary read of the disk. This walk is driven by the tool, takes no input,
 * and only ever runs behind `coverage`. What it finds is still filtered by an
 * import edge to a box, so relevance stays inherited rather than invented.
 *
 * `undefined` past the cap, meaning "do not report", never "nothing found".
 */
function sourceFilesUnder(rootAbsolute: string, workspace: Workspace, cap = WALK_FILE_CAP): string[] | undefined {
  const found: string[] = [];
  const queue = [rootAbsolute];
  while (queue.length) {
    const directory = queue.pop()!;
    for (const entry of workspace.list(directory)) {
      // A dotfile directory is either VCS, tooling, or cache; none is drawable.
      if (entry.startsWith(".") || NEVER_WALK.has(entry)) continue;
      const child = `${directory}${path.sep}${entry}`;
      const kind = workspace.stat(child);
      if (kind === "directory") queue.push(child);
      else if (kind === "file" && readableSource(entry)) {
        if (found.length >= cap) return undefined;
        found.push(child);
      }
    }
  }
  return found;
}

/**
 * How far the override sweep (#353) walks before every class method counts
 * as overridden. Higher than `WALK_FILE_CAP` because past it this answer
 * withholds every closed body that calls a method, where the others merely
 * go unreported; and it is text read once per check, parsed only where a
 * file names the class asked about.
 */
const OVERRIDE_WALK_CAP = 20_000;

/**
 * How many files are under a directory, and how many of them anything can read.
 *
 * `sourceFilesUnder` filters by licence on the way out, which is right for a
 * walk that nominates modules for boxes and wrong for the one question a
 * completeness claim must answer before it may go green: *was there anything
 * here I could not read?* Filtered, a directory of Go looks exactly like an
 * empty one, and the claim would be reported as held on the strength of a walk
 * that opened nothing.
 *
 * Scoped to the claimed directory rather than the repository, so the cost is
 * the subtree somebody named. `undefined` past the cap, meaning "do not
 * report", never "nothing found" -- the same contract as the walk above.
 */
function fileCensusUnder(
  rootAbsolute: string,
  workspace: Workspace,
): { total: number; readable: number } | undefined {
  let total = 0;
  let readable = 0;
  const queue = [rootAbsolute];
  while (queue.length) {
    const directory = queue.pop()!;
    for (const entry of workspace.list(directory)) {
      if (entry.startsWith(".") || NEVER_WALK.has(entry)) continue;
      const child = `${directory}${path.sep}${entry}`;
      const kind = workspace.stat(child);
      if (kind === "directory") queue.push(child);
      else if (kind === "file") {
        if (total >= WALK_FILE_CAP) return undefined;
        total += 1;
        if (readableSource(entry)) readable += 1;
      }
    }
  }
  return { total, readable };
}

/**
 * A `*` in the last segment, and only there.
 *
 * The restriction is the security design rather than a simplification: the
 * directory prefix stays literal, so expansion is one listing of one directory.
 * Allowing `**`, or a star mid-path, turns a model-authored string back into a
 * tree walk.
 */
export function globOf(target: string): { directory: string; pattern: RegExp } | undefined {
  if (!target.includes("*")) return undefined;
  const cut = target.lastIndexOf("/");
  const directory = cut < 0 ? "." : target.slice(0, cut);
  const last = target.slice(cut + 1);
  if (directory.includes("*") || last.includes("**")) return undefined;
  const body = last.split("*").map((part) => part.replace(REGEX_SPECIAL, "\\$&")).join("[^/]*");
  return { directory, pattern: new RegExp(`^${body}$`) };
}

/** Whether any of these refs names a path that exists in this repository. */
function pointsHere(refs: Array<string | undefined>, workspace: Workspace): boolean {
  return refs.some((ref) => {
    const target = ref ? parseRef(ref).path.replace(/\/+$/, "") : "";
    if (!target) return false;
    const absolute = workspace.resolve(globOf(target)?.directory ?? target);
    return absolute !== undefined && workspace.stat(absolute) !== "missing";
  });
}

/** Names directly inside a directory that are files. `undefined` past the cap. */
function filesIn(
  directoryAbsolute: string,
  workspace: Workspace,
  match?: RegExp,
): string[] | undefined {
  const entries = workspace.list(directoryAbsolute);
  if (entries.length > ANCHOR_ENTRY_CAP) return undefined;
  return entries.filter(
    (entry) =>
      (!match || match.test(entry))
      && workspace.stat(`${directoryAbsolute}/${entry}`) === "file",
  );
}

/** Whether any of these files mentions the symbol. Stops at the first hit. */
function mentionedIn(files: string[], symbol: string, workspace: Workspace): boolean {
  return files.some((file) => mentions(workspace.read(file), symbol));
}

/**
 * Judge one file against `@declared` / `@used`.
 *
 * `"unsupported"` is the language with no table, and `"ok"` covers both a
 * satisfied claim and a downgrade -- an unparseable file falls back to the caller's
 * mention check, which has already run. Every uncertainty here resolves quiet.
 */
function judgeAssertion(
  filePath: string,
  source: string,
  symbol: string,
  assertion: Assertion,
  tally: AssertionTally,
): "ok" | "unsupported" | { kind: "missing-declaration" | "unused-symbol" } {
  const evidence = symbolEvidence(filePath, source, symbol);
  if (!evidence) {
    tally.unsupportedLanguage += 1;
    return "unsupported";
  }
  if (evidence.downgraded) {
    tally.downgraded += 1;
    return "ok";
  }
  tally.checked += 1;
  if (assertion.declared && !evidence.declared) return { kind: "missing-declaration" };
  if (assertion.used && evidence.used < 1) return { kind: "unused-symbol" };
  return "ok";
}

/**
 * Whether any of these files satisfies the assertion. The set form of the
 * above: a directory or glob anchor claims the symbol lives somewhere inside,
 * so one file holding up the claim is enough.
 */
function assertedIn(
  files: string[],
  symbol: string,
  assertion: Assertion,
  workspace: Workspace,
  tally: AssertionTally,
): "ok" | "unsupported" | { kind: "missing-declaration" | "unused-symbol" } {
  let worst: "unsupported" | { kind: "missing-declaration" | "unused-symbol" } = "unsupported";
  for (const file of files) {
    const verdict = judgeAssertion(file, workspace.read(file), symbol, assertion, tally);
    if (verdict === "ok") return "ok";
    if (verdict !== "unsupported") worst = verdict;
  }
  return worst;
}

function inspect(
  node: { id: string; label: string },
  ref: string,
  provenance: Provenance,
  workspace: Workspace,
  tally: AssertionTally,
  importCache: ReadCache,
): Inspection {
  const { path: rawTarget, symbol: rawSymbol, owner } = parseRef(ref);
  const base = { node: node.id, label: node.label, ref, provenance };
  if (!rawTarget) {
    return { ...base, kind: "unresolvable-ref", detail: `"${ref}" names a symbol but no file.` };
  }
  // Refused before anything is read: however the file stands, a line number
  // was never going to work, and "no longer mentions 578-636" would say the
  // code changed when it did not.
  const colon = rawSymbol === undefined ? COLON_LINE.exec(rawTarget) : null;
  if (colon) return lineNumbers(base, colon[1], colon[2]);
  const lineShaped = rawSymbol !== undefined && LINE_NUMBERS.test(rawSymbol.split("@")[0].trim());
  if (lineShaped && !LONE_LINE.test(rawSymbol!.split("@")[0].trim())) {
    return lineNumbers(base, rawTarget, rawSymbol!);
  }
  /** What a symbol the target does not mention is reported as. */
  const notMentioned = (detail: string): DriftFinding => {
    if (lineShaped) return lineNumbers(base, rawTarget, rawSymbol!);
    return { ...base, kind: "missing-symbol", detail };
  };
  /**
   * A name written with its owner is that name (#382), so long as the files
   * have the owner. One they never mention is a typo or the wrong file, and
   * reading the name alone would hold `Wallet::new` up on `Money::new`.
   */
  const strangeOwner = (files: string[], where: string): DriftFinding | undefined => {
    if (!owner || files.some((file) => ownerIsHere(owner, file, workspace.read(file)))) return undefined;
    return {
      ...base,
      kind: "unresolvable-ref",
      detail: `${ref} names ${owner} as the owner of ${symbol}, and ${where} never mentions ${owner}.`,
    };
  };

  // A garbled assertion is loud immediately rather than becoming a claim that
  // silently checks nothing. It fails the turn it is written, while the author
  // is still there.
  const parsed = rawSymbol === undefined ? undefined : parseSymbol(rawSymbol);
  if (parsed && "garbled" in parsed) {
    return {
      ...base,
      kind: "unresolvable-ref",
      detail: `"@${parsed.garbled}" is not something a ref can claim. Use @declared, @used, or @declared+used.`,
    };
  }
  const symbol = parsed?.symbol;
  const assertion = parsed?.assertion;
  /** A `/`-prefixed symbol, with or without a method token, is a route claim. */
  const route = symbol === undefined ? undefined : routeOf(symbol);
  /** The finding an assertion verdict turns into, worded for where it looked. */
  const failed = (
    verdict: { kind: "missing-declaration" | "unused-symbol" },
    where: string,
  ): DriftFinding => ({
    ...base,
    kind: verdict.kind,
    detail:
      verdict.kind === "missing-declaration"
        ? `${where} no longer declares ${symbol}.`
        : `${where} mentions ${symbol} but never uses it beyond its declaration.`,
  });

  // A trailing slash says "directory" outright. That is the point of allowing
  // it: what `src/engine` means should not depend on what happens to be on disk
  // the day it is read.
  const explicitDirectory = rawTarget.endsWith("/");
  const target = explicitDirectory ? rawTarget.replace(/\/+$/, "") : rawTarget;

  if (route && (explicitDirectory || target.includes("*"))) {
    return {
      ...base,
      kind: "unresolvable-ref",
      detail: `${route.route} is a route, which one file serves. ${rawTarget} is not one file.`,
    };
  }

  const glob = globOf(target);
  if (target.includes("*") && !glob) {
    return {
      ...base,
      kind: "unresolvable-ref",
      detail: `${target} puts * outside the last path segment. One directory can be listed, never searched.`,
    };
  }

  const lookup = glob ? glob.directory : target;
  const absolute = workspace.resolve(lookup);
  if (!absolute) {
    // An inferred ref is a reading of someone's label, not a claim they made.
    // A label pointing outside the repo just is not a code reference.
    if (provenance === "inferred") return { skip: "ref-outside-repo" };
    return { ...base, kind: "unresolvable-ref", detail: `${lookup} is outside the repository.` };
  }

  const found = workspace.stat(absolute);
  if (found === "missing") {
    return { ...base, kind: "missing-file", detail: `${lookup} no longer exists.` };
  }

  /*
   * Present on disk is not the same as worth pointing at.
   *
   * This is the only check here that fires on a ref that *works*: everything
   * above and below asks whether the code moved, and this asks whether the box
   * was ever aimed at code. It sits after the `missing` branch on purpose --
   * a `target/` path that is also gone is more usefully reported as gone, and a
   * repository whose build directory has been cleaned should not start
   * reporting a different word for the same broken ref.
   */
  const generated = generatedRef(lookup, workspace);
  if (generated) {
    // An inferred ref is a reading of somebody's label, not a claim they made,
    // and it is dropped here for the same reason `ref-outside-repo` drops one:
    // there is no anchor to correct, only a guess to withdraw.
    if (provenance === "inferred") return { skip: "ref-generated" };
    return {
      ...base,
      kind: "generated-ref",
      detail: `${lookup} is inside ${generated.path}, which ${generated.manifest} generates. `
        + "A build artifact resolves forever and says nothing when the source behind it changes. "
        + "Point the box at the source it was built from.",
    };
  }

  if (glob) {
    if (found !== "directory") {
      return { ...base, kind: "unresolvable-ref", detail: `${glob.directory} is not a directory.` };
    }
    const matched = filesIn(absolute, workspace, glob.pattern);
    if (matched === undefined) return { skip: "anchor-too-large" };
    if (matched.length === 0) {
      return { ...base, kind: "empty-ref", detail: `${target} matches no files.` };
    }
    if (!symbol) return "ok";
    const code = matched.filter((name) => TS_JS.test(name)).map((name) => `${absolute}/${name}`);
    if (!mentionedIn(code, symbol, workspace)) {
      return notMentioned(`no file matching ${target} mentions ${symbol}.`);
    }
    const unowned = strangeOwner(code, `no file matching ${target}`);
    if (unowned) return unowned;
    if (!assertion) return "ok";
    const verdict = assertedIn(code, symbol, assertion, workspace, tally);
    return typeof verdict === "object" ? failed(verdict, `no file matching ${target}`) : "ok";
  }

  if (found === "directory") {
    const inside = filesIn(absolute, workspace);
    if (inside === undefined) return { skip: "anchor-too-large" };
    if (workspace.list(absolute).length === 0) {
      return { ...base, kind: "empty-ref", detail: `${target} is empty.` };
    }
    if (!symbol) return "ok";
    // A symbol asked for inside a directory used to be unresolvable. It is a
    // reasonable thing to mean -- "this lives somewhere in here" -- and one
    // listing plus that directory's own files answers it.
    const code = inside.filter((name) => TS_JS.test(name)).map((name) => `${absolute}/${name}`);
    if (code.length === 0) {
      return {
        ...base,
        kind: "unresolvable-ref",
        detail: `${target} holds no TypeScript or JavaScript, so ${symbol} cannot be looked for there.`,
      };
    }
    if (!mentionedIn(code, symbol, workspace)) {
      return notMentioned(`nothing directly in ${target} mentions ${symbol}.`);
    }
    const unowned = strangeOwner(code, `nothing directly in ${target}`);
    if (unowned) return unowned;
    if (!assertion) return "ok";
    const verdict = assertedIn(code, symbol, assertion, workspace, tally);
    return typeof verdict === "object" ? failed(verdict, `nothing directly in ${target}`) : "ok";
  }

  if (explicitDirectory) {
    return { ...base, kind: "unresolvable-ref", detail: `${target}/ is a file, not a directory.` };
  }
  if (route) {
    const pool = routePool(absolute, target, workspace, importCache);
    // A file writing no route literals at all is a file whose routing cannot be
    // read. Skipped and counted, never guessed at -- the same answer this gives
    // for a language it has no reader for.
    if (pool.size === 0) return { skip: "no-route-literals" };
    if (poolShows(pool, route.route)) return "ok";
    return {
      ...base,
      kind: "missing-route",
      detail: `${target} no longer serves ${route.route}.`,
    };
  }
  if (!symbol) return "ok";
  const source = workspace.read(absolute);
  if (!mentions(source, symbol)) {
    return notMentioned(`${target} no longer mentions ${symbol}.`);
  }
  const unowned = strangeOwner([absolute], target);
  if (unowned) return unowned;
  if (!assertion) return "ok";
  const language = languageOf(absolute);
  const spelled = language ? spelledHere(source, symbol, language) : symbol;
  const verdict = judgeAssertion(target, source, spelled, assertion, tally);
  return typeof verdict === "object" ? failed(verdict, target) : "ok";
}

/**
 * What one run has already read off disk.
 *
 * Imports are cached per file, and the tsconfig a file resolves its nicknames
 * against is cached per directory. Both belong to one run and neither outlives
 * it: a config read once and remembered forever is a fact with a shelf life,
 * which is the rot this whole check exists to catch.
 */
export interface ReadCache {
  imports: Map<string, Array<{ abs: string; rel: string }>>;
  configs: ConfigCache;
}

/**
 * Every import in a file, cached per file within one check.
 *
 * Two readers behind one question, chosen by the file's licence: JavaScript and
 * TypeScript by the regex below, everything else measured by `deps.ts`. Callers
 * ask "what does this file import" and get one answer either way, which is the
 * point -- a caller that had to know the language would be a fourth place the
 * engine could disagree with itself about which languages it can read.
 *
 * The regex is over-eager and always has been, which is survivable because this
 * is a *confirming* channel: a specifier it invents either resolves to a real
 * file, and the confirmation is at worst generous, or it is dropped. It is not
 * evidence any "wrong" verdict may rest on -- `deps.ts` reads the grammar for
 * that, and refuses what this cannot tell apart. Measured over this repo the
 * difference is a single edge: `path.join(import.meta.dirname,
 * "../docs/diagrams/board-internals.excalidraw")` reads here as an import of a
 * diagram.
 *
 * Resolution itself moved to `resolve.ts` and is now shared with that reader.
 * One resolver, because two would drift apart, and the day they disagreed is
 * the day a verdict rested on a path the other channel never tried. The move
 * brought tsconfig nicknames (`@/engine/foo`) along, which this never handled;
 * on this repo that changes nothing, since it declares none.
 */
function getImports(
  fileAbsolute: string,
  fileRelative: string,
  workspace: Workspace,
  cache: ReadCache,
): Array<{ abs: string; rel: string }> {
  if (cache.imports.has(fileAbsolute)) {
    return cache.imports.get(fileAbsolute)!;
  }

  const imports: Array<{ abs: string; rel: string }> = [];
  const found = workspace.stat(fileAbsolute);
  if (found !== "file") {
    cache.imports.set(fileAbsolute, imports);
    return imports;
  }

  /*
   * A language with a licence but not this regex is read by `deps.ts` instead.
   *
   * The regex below knows the shape of a JavaScript import and nothing else, so
   * pointing it at Rust finds no dependencies at all -- and an empty answer is
   * indistinguishable here from a file that genuinely imports nothing, which is
   * how a confirming channel starts flagging true arrows. `deps.ts` returns the
   * same fields for either language, so what changes is the reader and not the
   * shape.
   *
   * `complete` and `dynamic` are deliberately not consulted. They exist so a
   * *refutation* can be withheld from a file we could not fully read; this is a
   * confirming caller, and a confirmation off a partly-read file is at worst
   * generous -- the same trade the regex has always made.
   */
  const language = licensedLanguage(fileRelative);
  if (!language) {
    cache.imports.set(fileAbsolute, imports);
    return imports;
  }

  const source = workspace.read(fileAbsolute);

  if (language !== "typescript") {
    const read = readDependencies(fileRelative, source, workspace, cache.configs);
    for (const dependency of read?.dependencies ?? []) {
      if (!dependency.file) continue;
      const absolute = workspace.resolve(dependency.file);
      if (!absolute || imports.some((existing) => existing.abs === absolute)) continue;
      imports.push({ abs: absolute, rel: dependency.file });
    }
    cache.imports.set(fileAbsolute, imports);
    return imports;
  }

  // Match relative imports: import x from "path", require("path"), import("path"), export ... from "path"
  // Patterns:
  //   - import ... from "path" / export ... from "path"
  //   - require("path")
  //   - import("path")
  //   - import "path" (rarely used but valid)
  const importRegex = /(?:import|export|require|from)\s+[^"'`]*?["'`](\.[^"'`]+)["'`]|require\s*\(\s*["'`](\.[^"'`]+)["'`]\s*\)|import\s*\(\s*["'`](\.[^"'`]+)["'`]\s*\)/g;
  let match;
  while ((match = importRegex.exec(source)) !== null) {
    const spec = match[1] || match[2] || match[3];
    if (spec) {
      const resolved = resolveDependency(spec, fileRelative, workspace, cache.configs);
      if (resolved) {
        imports.push(resolved);
      }
    }
  }

  cache.imports.set(fileAbsolute, imports);
  return imports;
}

/**
 * One end of a `@calls` question: a file, its text, and what its imports point at.
 *
 * Deliberately **not** `getImports`. That channel is the over-eager regex one,
 * survivable because it only ever confirms; this word can say *wrong*, so its
 * evidence comes from `deps.ts`, the reader three languages have been measured
 * against. A specifier the regex invented has no business inside an accusation.
 *
 * `open` hands the reader one more file, which is what lets it follow a name
 * through a barrel or a re-export. It reads through the same workspace and the
 * same config cache, so following a name costs a parse and never a second
 * resolver.
 *
 * `undefined` when the file has no grammar, or the dependency reader declines
 * it -- and the caller reports that as a refusal rather than as an absence.
 */
function callSide(
  file: string,
  workspace: Workspace,
  configs: ConfigCache,
  closedBodyReferee?: ClosedBodyReferee,
  /**
   * Put a call the text cannot place to "go to definition" rather than to the
   * receiver's type (#351). Only `@calls`' own tail asks for it; see
   * `CallSide.declarationAt`.
   */
  askDefinition = false,
  /**
   * Which methods a subclass declares again (#353), for the side whose calls
   * a closed-body accusation rests on. See `CallSide.overridden`.
   */
  overrides?: Overrides,
  /**
   * Where the repository stores a routine under another name (#351), for the
   * same side. See `CallSide.runsUnderAnotherName`.
   */
  stored?: Stored,
): CallSide | undefined {
  const declarationAt = askDefinition ? closedBodyReferee?.declarationAt?.bind(closedBodyReferee) : undefined;
  const readSide = (target: string): CallSide | undefined => {
    const language = languageOf(target);
    if (!language) return undefined;
    const absolute = workspace.resolve(target);
    if (!absolute || workspace.stat(absolute) !== "file") return undefined;
    const source = workspace.read(absolute);
    const declared = readDependencies(target, source, workspace, configs)?.dependencies;
    if (!declared) return undefined;
    const written = <T extends { how: string; test?: true }>(findings: readonly T[]): readonly T[] =>
      isTestFile(target) ? findings : inProduct(findings);
    return {
      file: target,
      source,
      language,
      imports: callImports(declared),
      open: (wanted) => {
        const other = readSide(wanted);
        return other
          ? { source: other.source, language: other.language, imports: other.imports }
          : undefined;
      },
      ...(closedBodyReferee ? { resolveReceiver: (at) => closedBodyReferee.resolveReceiver(target, at) } : {}),
      ...(declarationAt ? { declarationAt: (at) => declarationAt(target, at) } : {}),
      ...(overrides ? { overridden: (holder, member) => overrides.below(holder, member) } : {}),
      /*
       * What the product writes, and not what its tests do (owner decision,
       * 2026-11-25): a test hands a routine around to drive it, which says
       * nothing about how the code under test reaches it (`inProduct`).
       * Unless the tail is itself a test: then what tests hand around is
       * what it may be calling.
       */
      ...(stored ? {
        runsUnderAnotherName: (name, member, language) => written(stored.findings(name, member, language)).length > 0,
        storedFindings: (name, member, language) => written(stored.findings(name, member, language)),
      } : {}),
      // Whether a doubted call could be the head at all, on the TypeScript compiler's word (calls research 2026-11).
      ...(askDefinition && closedBodyReferee?.calleeCanHold
        ? { calleeCanHold: (at, head) => closedBodyReferee.calleeCanHold!(target, at, head) }
        : {}),
      ...(askDefinition && closedBodyReferee?.forgetsShapeAt
        ? { forgetsShape: (file, line, names) => closedBodyReferee.forgetsShapeAt!(file, line, names) }
        : {}),
      ...(askDefinition && closedBodyReferee?.compiledCrateOf
        ? { compiled: () => closedBodyReferee.compiledCrateOf!(target) }
        : {}),
      ...(language === "rust" ? { packageFiles: () => rustPackageFiles(target, workspace) } : {}),
    };
  };
  return readSide(file);
}

const packageFiles_ = new WeakMap<Workspace, Map<string, string[] | null>>();
/** More files than this in one package and the listing gives up: a struct there stays "not sure". */
const PACKAGE_FILE_LIMIT = 4_000;

/**
 * Every `.rs` file of the Cargo package a Rust file belongs to (#459): the
 * directory of the nearest `Cargo.toml` above it, walked whole, leaving out
 * `target/`, hidden directories and any nested package. A superset of the
 * crate's own modules -- it also holds the package's tests, examples and
 * benches -- which is the safe side for a reading that must see every
 * `impl` of a struct before it may say the struct calls nothing.
 */
function rustPackageFiles(file: string, workspace: Workspace): string[] | undefined {
  const isFile = (relative: string) => {
    const absolute = workspace.resolve(relative);
    return absolute !== undefined && workspace.stat(absolute) === "file";
  };
  let dir = path.posix.dirname(file);
  for (;;) {
    if (isFile(dir === "." ? "Cargo.toml" : `${dir}/Cargo.toml`)) break;
    if (dir === "." || dir === "") return undefined;
    dir = path.posix.dirname(dir);
  }
  const known = packageFiles_.get(workspace) ?? new Map<string, string[] | null>();
  packageFiles_.set(workspace, known);
  if (known.has(dir)) return known.get(dir) ?? undefined;
  const files: string[] = [];
  let whole = true;
  const walk = (relative: string, top: boolean): void => {
    if (!whole) return;
    const absolute = workspace.resolve(relative);
    if (!absolute || workspace.stat(absolute) !== "directory") return;
    if (!top && isFile(`${relative}/Cargo.toml`)) return;
    for (const name of workspace.list(absolute)) {
      if (name.startsWith(".") || (top && name === "target")) continue;
      const child = relative === "." ? name : `${relative}/${name}`;
      const childAbsolute = workspace.resolve(child);
      if (!childAbsolute) continue;
      const kind = workspace.stat(childAbsolute);
      if (kind === "directory") walk(child, false);
      else if (kind === "file" && name.endsWith(".rs")) files.push(child);
      if (files.length > PACKAGE_FILE_LIMIT) { whole = false; return; }
    }
  };
  walk(dir, true);
  known.set(dir, whole ? files : null);
  return whole ? files : undefined;
}

/**
 * Whether any of these fields, none with a type written, holds the head on
 * the compiler's word (#397): `typePartsAt` at each field's name.
 *
 * A part the compiler placed matches on its place. Python's parts come back
 * as names only, and a name alone could be some other class that shares it
 * -- a library's `Headers` beside the repository's -- which here would add a
 * green, not withdraw a red (#395). So a bare name confirms only when the
 * holder's own file binds that name to the head's file: declared there, or
 * imported from it. A field whose type nothing in the file names gives no
 * answer, never a no.
 */
function untypedFieldHolds(
  referee: ClosedBodyReferee | undefined,
  file: string,
  fields: Site[],
  head: { file: string; names: string[]; name: string; at: DeclaredAt[] },
  workspace: Workspace,
  configs: ConfigCache,
): boolean {
  if (!referee?.typePartsAt || head.at.length === 0) return false;
  let bound: { side: CallSide; bindings: NonNullable<ReturnType<typeof bindingsIn>> } | undefined | null;
  const boundToHead = (name: string): boolean => {
    if (!head.names.includes(name)) return false;
    if (bound === undefined) {
      const side = callSide(file, workspace, configs);
      const bindings = side ? bindingsIn(side.source, side.language) : undefined;
      bound = side && bindings ? { side, bindings } : null;
    }
    if (!bound) return false;
    const placed = placeName(name, bound.side, bound.bindings);
    return "file" in placed && placed.file === head.file && head.names.includes(placed.as ?? name);
  };
  for (const field of fields) {
    const answer = referee.typePartsAt(file, field);
    for (const part of answer?.parts ?? []) {
      const placed = part.at;
      if (placed === "outside") continue;
      if (placed ? head.at.some((at) => at.file === placed.file && at.line === placed.line) : boundToHead(part.name)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Whether a type is one of the head through its bases' own base lists (#393).
 *
 * `conformedTypes` reads one declaration. `A extends B` with B extending the
 * head reads there as "names other things", and that was a red resting on
 * half of what is written: `measure:compiler-true` found 14 in TanStack's
 * interfaces alone. So each base is followed to its own declaration, a file
 * at a time, through the same import reading `@calls` places names with.
 *
 *   "reaches"     a written chain gets to the head
 *   "closed"      every base was followed to its declaration, or left the
 *                 repository -- a global (`Error`, `Exception`) or a
 *                 package, neither of which can derive from a type here --
 *                 and none got there
 *   "unfollowed"  some base could not be followed, so "not one of it" is not
 *                 read off writing any more
 */
function baseChain(
  file: string,
  subject: string,
  targets: readonly string[],
  workspace: Workspace,
  configs: ConfigCache,
): "reaches" | "closed" | "unfollowed" {
  const wanted = new Set(targets);
  const seen = new Set<string>();
  let unfollowed = false;
  let frontier = [{ file, name: subject }];
  for (let depth = 0; frontier.length > 0; depth += 1) {
    if (depth > 12) return "unfollowed";
    const next: typeof frontier = [];
    for (const { file: at, name } of frontier) {
      if (seen.has(`${at}#${name}`)) continue;
      seen.add(`${at}#${name}`);
      const side = callSide(at, workspace, configs);
      const read = side ? declaredBases(side.source, name, side.language) : undefined;
      if (!side || !read || "why" in read || read.doubt || !read.closed) {
        unfollowed = true;
        continue;
      }
      const bindings = bindingsIn(side.source, side.language);
      const mayLandHere = new Set((readDependencies(at, side.source, workspace, configs)?.dependencies ?? [])
        .filter((one) => one.unplaced).map((one) => one.specifier));
      for (const base of read.bases) {
        if (wanted.has(base.name)) return "reaches";
        if (!/^[\w$]+$/.test(base.name) || !bindings) { unfollowed = true; continue; }
        const placed = placeName(base.name, side, bindings);
        if (!("why" in placed)) {
          next.push({ file: placed.file, name: placed.as ?? base.name });
          continue;
        }
        const specifier = bindings.imported.get(base.name)?.specifier;
        const leftTheRepository = placed.why === "unbound"
          || (placed.why === "unplaced" && specifier !== undefined && !mayLandHere.has(specifier));
        if (!leftTheRepository) unfollowed = true;
      }
    }
    frontier = next;
  }
  return unfollowed ? "unfollowed" : "closed";
}

/**
 * For a compiler's answer about a place: whether its parts may be what the
 * arrow's type end stands for, when that end is an alias (#479). Undefined for
 * an end that is not one, which leaves the question as it was.
 */
function aliasParts(source: string, language: Language, symbols: string[]): ((parts: string[]) => boolean) | undefined {
  const stands = standsFor(source, language, symbols);
  return stands.length > 0 ? (parts) => partsMayBe(parts, language, stands) : undefined;
}

/**
 * The same sites, with a written type no longer counted as written where a
 * name in it is an alias, or a name in this repository that cannot be
 * followed to its declaration (#393).
 *
 * `element: ExcalidrawElement` names a union of eleven element types, one of
 * them the head, in another file. Read as written it was "names something
 * else", and `measure:compiler-true` found 934 correct excalidraw arrows red
 * with no compiler on it. An alias says what it stands for only where it is
 * declared, so each name is followed there, the way `@calls` places names.
 * A name that leaves the repository -- a global, a package -- cannot stand
 * for a type here except through a type argument, which is written.
 */
function throughAliases(file: string, sites: Site[], workspace: Workspace, configs: ConfigCache): Site[] {
  if (!sites.some((one) => one.written && one.annotation)) return sites;
  const hidesSomething = aliasesIn(file, workspace, configs);
  const source = workspace.read(workspace.resolve(file) ?? file);
  return sites.map((one) => {
    if (!one.written || !one.annotation) return one;
    const text = source.slice(one.annotation.start, one.annotation.end);
    // Names in type position only: not a member after a dot, not a string's insides.
    const names = [...text.replace(/(["'`]).*?\1/g, "").matchAll(/(?<![\w$.])[A-Za-z_$][\w$]*/g)].map((match) => match[0]);
    return names.some(hidesSomething) ? { ...one, written: false } : one;
  });
}

/**
 * Whether a name, as this file would mean it, stands for another type: an
 * alias declared here or where an import of it leads, or a name in this
 * repository that cannot be followed to its declaration. A global or a
 * package's name does not. `throughAliases` asks it of what a file writes;
 * the gate asks it of what pyright answers, which prints an alias by its name
 * and stops there (#393: httpx's `timeout: TimeoutTypes` read as "no Timeout").
 */
function aliasesIn(file: string, workspace: Workspace, configs: ConfigCache): (name: string) => boolean {
  const side = callSide(file, workspace, configs);
  const bindings = side ? bindingsIn(side.source, side.language) : undefined;
  if (!side || !bindings) return () => true;
  const mayLandHere = new Set((readDependencies(file, side.source, workspace, configs)?.dependencies ?? [])
    .filter((one) => one.unplaced).map((one) => one.specifier));
  const hides = new Map<string, boolean>();
  const hidesSomething = (name: string): boolean => {
    if (!hides.has(name)) {
      let hidden: boolean;
      const here = declaresAlias(side.source, side.language, name);
      if (here !== undefined) hidden = here;
      else {
        const placed = placeName(name, side, bindings);
        if (!("why" in placed)) {
          const target = workspace.resolve(placed.file);
          const language = languageOf(placed.file);
          const there = target && language && workspace.stat(target) === "file"
            ? declaresAlias(workspace.read(target), language, placed.as ?? name)
            : undefined;
          hidden = there !== false;
        } else {
          const specifier = bindings.imported.get(name)?.specifier;
          const left = placed.why === "unbound"
            || (placed.why === "unplaced" && specifier !== undefined && !mayLandHere.has(specifier));
          hidden = !left;
        }
      }
      hides.set(name, hidden);
    }
    return hides.get(name)!;
  };
  return hidesSomething;
}

/**
 * A live receiver resolver for `@calls`' closed-body absence check (#233).
 *
 * Defined here rather than as `referee-ts.ts`'s `TsReferee` directly: this
 * shape is what the check wants asked, and who can answer it differs by
 * language and by caller. `src/engine/referee.ts` builds the TypeScript one
 * in process, which is what the MCP server, the live board and
 * `bench:planted` all now get (#328); `scripts/check-drift.mjs` builds a
 * wider one that also answers for Python and Rust, over language servers it
 * can afford to wait for. `file` is repo-relative, matching `CallSide.file`,
 * because the engine never holds an absolute path.
 *
 * `undefined` on this interface is not distinguished from "no referee at all"
 * anywhere `checkDrift` reads it: a receiver `callSitesIn` cannot place stays
 * a plain `receiver` refusal either way, exactly as it always has.
 */
export interface ClosedBodyReferee {
  resolveReceiver(file: string, at: { start: number; end: number }): ReceiverResolution | undefined;
  /**
   * "Go to definition" at a call's own name (#255): where the function called
   * there is declared, as a repo-relative file and a 1-based line, `"outside"`
   * when that is not in the repository, `undefined` when nothing answered.
   *
   * Optional, because only a caller holding a checker can answer it: the
   * in-process TypeScript referee everywhere (#328), and `check-drift.mjs`'s
   * wider one for Python and Rust as well. Without it `@accesses` still finds
   * a helper the call reader placed by itself, and counts the rest as calls it
   * could not see into.
   *
   * `concrete` (#351) is `false` when the declaration is one a runtime puts
   * something else in place of -- an interface's or a trait's member, an
   * abstract one, a Protocol's -- by the same rule each language already
   * applies to a receiver's type. Absent means nobody said, and `@calls`
   * reads that as `false`: its closed-body check may not accuse on it.
   */
  declarationAt?(file: string, at: { start: number; end: number }): { file: string; line: number; concrete?: boolean } | "outside" | undefined;
  /**
   * What the name declared at this range is (#343): whether a value of its
   * type can be called, and whether it is a type. Asked by the wrong-kind-of-end
   * check (`parts.ts`) about a value the text cannot judge, and `undefined`
   * wherever the compiler cannot say -- which reads as no answer at all.
   */
  kindAt?(file: string, at: { start: number; end: number }): ValueKind | undefined;
  /**
   * Whether the name declared at this range could be rendered as a JSX
   * component (#363), which is what lets a function stand at the far end of
   * `@builds`. TypeScript's compiler answers it (`referee-ts.ts`); `undefined`
   * is no answer, and a function nobody answered for is not accused.
   */
  renderableAt?(file: string, at: { start: number; end: number }): boolean | undefined;
  /**
   * Every class the class declared at this range derives from, at any depth
   * (#362's review) -- `extends` and `implements` in TypeScript, the bases in
   * Python -- as repo-relative files and 1-based lines of each one's name. A
   * parent outside the repository is left out, and the walk stops there: it
   * cannot derive from anything in here. `undefined` when the compiler could
   * not place every parent, which is no answer.
   *
   * Asked by `@builds` before it calls `new Leaf()` evidence of "creates
   * something else": a Leaf two levels below the head is a head.
   */
  ancestorsAt?(file: string, at: { start: number; end: number }): Array<{ file: string; line: number }> | undefined;
  /**
   * The crate the Rust compiler built a file into (#357), for the tail of a
   * `@calls` arrow whose text reading stopped short. `referee-live.ts`
   * answers it from `referee-rustc.ts`'s builds; everything else leaves it
   * out, and the text reading stands.
   */
  compiledCrateOf?(file: string): CompiledCrate | undefined;
  /*
   * The four questions a red is put to before it is shown (#393). What each
   * asks, which languages answer it, and how an answer is read are in
   * `compiler-questions.ts`; nothing in this file asks them yet.
   */
  /** What the type of the name or expression at this range is made of. */
  typePartsAt?(file: string, at: { start: number; end: number }): TypeParts | undefined;
  /** Whether the type declared at this range can be used where `target`'s type is expected. */
  fitsAt?(file: string, at: { start: number; end: number }, target: DeclaredAt): boolean | undefined;
  /** Which file the module path (or Rust macro path) at this range resolves to. */
  importTargetAt?(file: string, at: { start: number; end: number }): ImportTarget | undefined;
  /** Every routine the member `name` of the value at this range lands on. */
  memberAt?(file: string, at: { start: number; end: number }, name: string): MemberTarget[] | undefined;
  /**
   * Whether any class or interface the class declared at this range derives
   * from is declared outside the repository: the parents `ancestorsAt` leaves
   * out (#398). TypeScript only.
   */
  parentsOutsideAt?(file: string, at: { start: number; end: number }): boolean | undefined;
  /**
   * Whether the value called at this range could be the head (calls research
   * 2026-11, step 2): `false` only on the compiler's word that none of the
   * head's declarations in `head.file` fits the called value's type, or that
   * a plain call cannot run the head's `constructor`. `head.at` asks about a
   * function with no name by its range instead. TypeScript only; repo-relative.
   */
  calleeCanHold?(file: string, at: { start: number; end: number }, head: { file: string; names: readonly string[]; at?: { start: number; end: number } }): boolean | undefined;
  /**
   * Whether one of `names`, written as a value on this 1-based line, is
   * handed to a type that forgets what it is (`any`, `unknown`, `Function`,
   * `{}`) or is cast. TypeScript only; repo-relative.
   */
  forgetsShapeAt?(file: string, line: number, names: readonly string[]): boolean | undefined;
}

/**
 * Whether a function this routine calls visibly reads the member (#255).
 *
 * Each call is followed one hop. Placed by the call reader at a routine in
 * this repository, that routine's reads answer it; placed outside the
 * repository, it cannot be a helper anybody draws; otherwise the caller's
 * checker is asked where the called name is declared, and the routine holding
 * that line answers. What is left is counted and returned, never guessed at.
 */
function helperReading(
  /**
   * Repo-relative, and it has to be: everything below resolves it again.
   *
   * `callSide` and `sourceOf` both go through `workspace.resolve`, which
   * refuses an absolute path by design (`AGENTS.md`'s confinement rule), and
   * `declarationAt` is asked and answers in repo-relative paths too. Handed the
   * absolute path this check had in hand, every one of those failed silently
   * and the routine came back as one call nobody could see into -- so the red
   * described a call the routine did not make, and the one refusal this
   * function exists for never fired on a real board. Every test it had passed,
   * because the workspace they build resolves a relative path to itself.
   */
  file: string,
  evidence: NotReadEvidence,
  member: string,
  workspace: Workspace,
  configs: ConfigCache,
  referee: ClosedBodyReferee | undefined,
): { via: string } | { unseen: number } {
  const side = callSide(file, workspace, configs, referee);
  const reading = side ? callSitesIn(side) : undefined;
  if (!reading?.read) return { unseen: 1 };
  const sameLine = reading.bodies.filter((one) => one.line === evidence.line);
  const body = sameLine.length === 1 ? sameLine[0] : sameLine.find((one) => one.routine === evidence.routine);
  if (!body) return { unseen: 1 };

  const sourceOf = (target: string) => {
    const absolute = workspace.resolve(target);
    return absolute && workspace.stat(absolute) === "file" ? workspace.read(absolute) : undefined;
  };
  let unseen = 0;
  for (const site of body.sites) {
    if (site.file === EXTERNAL_RECEIVER) continue;
    let members: Set<string> | undefined;
    if (site.file !== undefined) {
      const source = sourceOf(site.file);
      const language = languageOf(site.file);
      members = source !== undefined && language ? membersReadByName(source, site.name, language) : undefined;
    }
    if (!members && site.nameAt && referee?.declarationAt) {
      const declared = referee.declarationAt(file, site.nameAt);
      if (declared === "outside") continue;
      if (declared) {
        const source = sourceOf(declared.file);
        const language = languageOf(declared.file);
        const holding = source !== undefined && language ? membersReadAt(source, declared.line, language) : undefined;
        /*
         * Declared inside this routine itself -- `isTest(file)` where `isTest`
         * is a parameter, or a local holding whatever was picked. The lookup
         * lands on that binding, whose value is not in the text: a call
         * nobody can see into, not a call to the routine around it.
         */
        const itself = holding !== undefined && declared.file === file
          && holding.routine === evidence.routine && holding.line === evidence.line;
        members = holding && !itself ? holding.members : undefined;
      }
    }
    if (!members) { unseen += 1; continue; }
    if (readsMember(members, member)) return { via: site.name };
  }
  return { unseen };
}

/** How far `handsWhole` follows a value into the functions it is handed to. */
const WHOLE_DEPTH = 3;

const isReceiver = (one: HandedWhole) => typeof one.slot === "object" && "receiver" in one.slot;

/**
 * Whether the routine hands a value of the arrow's type, whole, to code that
 * may read every member it has (#388) -- the call that does, as written.
 *
 * `JSON.stringify(c)`, `asdict(c)` and a derived `c.clone()` read every field
 * of `c` without writing one name, and that is the only way they can: code
 * that does not know `c` is a Config cannot name `width`, so if it reaches the
 * fields at all it walks them. The same rule `asdict` and Rust's derived
 * `Debug` were already quiet on, and the same as a class reading through its
 * methods. So the value is followed to whatever receives it:
 *
 * - **outside the repository**: a library's or the language's own code,
 *   which cannot name your fields. It may read all. Usually only the
 *   compiler can say a call lands there, so the red carries the question.
 * - **a method the type itself does not declare**, `c.clone()`: derived,
 *   inherited or the language's own. It may read all.
 * - **a routine in the repository**: read it. It may read all when it walks
 *   the parameter that received the value (a spread, `c[k]`, a macro) or
 *   hands that parameter on to one of these in turn -- `serialize(c)` whose
 *   body is `JSON.stringify(v)`. A routine typed to take a Config and reading
 *   only `.height` does not.
 *
 * A call nobody can place keeps the red, as a helper nobody can see into
 * does (#255): silence needs somewhere to stand. So does a value that lands in
 * a splat, or a chain longer than `WHOLE_DEPTH`.
 *
 * Only a value the code says is the arrow's type is followed: written so
 * (`c: Config`), or the compiler says so. A routine handing on a `string`, or
 * a value nothing can place, keeps its red -- that is the population every
 * wrong arrow in #255's measurement sat in.
 *
 * It never confirms. A serializer may skip a field (`toJSON`,
 * `#[serde(skip)]`, `field(repr=False)`), so "may read every field" is grounds
 * for silence and not for green.
 */
function handsWhole(
  file: string,
  evidence: NotReadEvidence,
  member: string,
  head: { file: string; source: string; language: Language; names: string[] },
  workspace: Workspace,
  configs: ConfigCache,
  referee: ClosedBodyReferee | undefined,
): string | undefined {
  const names = new Set(head.names.map((name) => name.split(/::|\./).pop()!));
  const declarations = [...names].map((name) => declaredIn(head.source, head.language, head.file, name));

  /** Whether the value handed is the arrow's type: written so, or the compiler says. */
  const isHead = (one: HandedWhole): boolean => {
    if (one.verdict.verdict === "resolved" && names.has(one.verdict.evidence.type)) return true;
    const answer = referee?.typePartsAt?.(file, one.at);
    if (!answer) return false;
    /*
     * A method on a `Config[]` is the array's, not Config's: as a receiver
     * the value has to be the type itself. As an argument, anything made of
     * it -- `JSON.stringify(configs)` walks every element.
     */
    if (isReceiver(one) && answer.parts.length !== 1) return false;
    return declarations.some(({ name, at }) => at.some((place) => partsInclude(answer, { name, at: place }) === true));
  };

  const sourceOf = (target: string) => {
    const absolute = workspace.resolve(target);
    return absolute && workspace.stat(absolute) === "file" ? workspace.read(absolute) : undefined;
  };
  const sitesOf = (target: string, line: number) => {
    const side = callSide(target, workspace, configs, referee);
    const reading = side ? callSitesIn(side) : undefined;
    return reading?.read ? reading.bodies.find((one) => one.line === line)?.sites ?? [] : [];
  };

  /** Where a call lands: a library's, nobody knows, or these routines in the repository. */
  const landing = (
    target: string, sites: CallSitePlaced[], one: HandedWhole,
  ): "outside" | "unknown" | { file: string; routines: RoutineReads[] } => {
    const site = sites.find((each) => each.nameAt?.start === one.calleeAt.start);
    if (site?.file === EXTERNAL_RECEIVER) return "outside";
    if (site?.file !== undefined) {
      const source = sourceOf(site.file);
      const language = languageOf(site.file);
      const routines = source !== undefined && language ? routinesReadByName(source, site.name, language) : [];
      if (routines.length > 0) return { file: site.file, routines };
    }
    const declared = referee?.declarationAt?.(target, one.calleeAt);
    if (declared === "outside") return "outside";
    if (declared) {
      const source = sourceOf(declared.file);
      const language = languageOf(declared.file);
      const routine = source !== undefined && language ? routineReadAt(source, declared.line, language) : undefined;
      if (routine) return { file: declared.file, routines: [routine] };
    }
    return "unknown";
  };

  /** The parameter of `routine` that receives `one`, or `undefined` when no name does. */
  const receiving = (routine: RoutineReads, one: HandedWhole): string | undefined => {
    const takesSelf = routine.params[0] === "self" || routine.params[0] === "cls";
    if (isReceiver(one)) return takesSelf ? routine.params[0] : "this";
    if (typeof one.slot === "object" && "keyword" in one.slot) {
      const keyword = one.slot.keyword;
      return routine.params.includes(keyword) ? keyword : undefined;
    }
    const position = (one.slot as number) + (one.method && takesSelf ? 1 : 0);
    return routine.params[position] || undefined;
  };

  /** Whether `routine` may read every member of the value its parameter `name` holds. */
  const walks = (target: string, routine: RoutineReads, name: string | undefined, depth: number): boolean => {
    if (!name || depth >= WHOLE_DEPTH) return false;
    if (routine.hazards.length > 0) return true;
    if (readsMember(routine.sites.map((site) => site.member), member)) return true;
    const own = name === "self" || name === "this" || name === "cls";
    const onward = routine.handed.filter((one) => one.name === name || (own && (one.name === "self" || one.name === "this")));
    if (onward.length === 0) return false;
    const sites = sitesOf(target, routine.line);
    return onward.some((one) => receives(target, routine.line, sites, one, depth + 1) !== undefined);
  };

  /** Whether whatever receives `one` may read every member of it: the call, as written, when so. */
  const receives = (
    target: string, line: number, sites: CallSitePlaced[], one: HandedWhole, depth: number,
  ): string | undefined => {
    const written = `${one.callee}(..)`;
    if (isReceiver(one) && depth === 0) {
      // The type's own method is a routine like any other; anything else on it is not written there.
      const declared = declaresMember(head.source, [...names], one.callee, head.language);
      if (!("declares" in declared && declared.declares)) return written;
    }
    const landed = landing(target, sites, one);
    if (landed === "outside") return written;
    if (landed === "unknown") return undefined;
    /*
     * Landing on the routine itself is a call to a parameter or a local --
     * `measure(config)` -- whose value is not in the text: a call nobody can
     * see into, as `helperReading` reads it.
     */
    return landed.routines
      .filter((routine) => !(landed.file === target && routine.line === line))
      .some((routine) => walks(landed.file, routine, receiving(routine, one), depth))
      ? written
      : undefined;
  };

  const handed = evidence.handed.filter(isHead);
  if (handed.length === 0) return undefined;
  const sites = sitesOf(file, evidence.line);
  for (const one of handed) {
    const found = receives(file, evidence.line, sites, one, 0);
    if (found) return found;
  }
  return undefined;
}

/**
 * The regex channel's imports for one file, exposed for measurement only.
 *
 * The licence step compares a parsed reader against this, and the comparison is
 * only worth anything if it runs the *actual* channel rather than a paraphrase
 * of it. Never call this as evidence: it is the over-eager one, and knowing by
 * how much is the entire point of exporting it.
 */
export function regexImports(
  fileAbsolute: string,
  fileRelative: string,
  workspace: Workspace,
): Array<{ abs: string; rel: string }> {
  return getImports(fileAbsolute, fileRelative, workspace, { imports: new Map(), configs: new Map() });
}

/**
 * Extract route literals (strings starting with "/") from a file.
 */
function getRouteLiterals(file: string, workspace: Workspace): Set<string> {
  const routes = new Set<string>();
  const found = workspace.stat(file);
  if (found !== "file") {
    return routes;
  }

  const source = workspace.read(file);
  // Match: /(\/[A-Za-z0-9_\-./:]+)/
  const routeRegex = /(['"`])(\/[A-Za-z0-9_\-./:]+)\1/g;
  let match;
  while ((match = routeRegex.exec(source)) !== null) {
    const route = match[2];
    if (route && route.length > 1) {
      routes.add(route);
    }
  }

  return routes;
}

/**
 * Route literals a file can be held to: its own, plus its direct imports'.
 *
 * One hop, the same neighbourhood the arrow check already reads, because a
 * server that registers its handlers in one file and names them in another is
 * ordinary and neither file alone tells the truth.
 */
function routePool(
  fileAbsolute: string,
  fileRelative: string,
  workspace: Workspace,
  importCache: ReadCache,
): Set<string> {
  const pool = new Set(getRouteLiterals(fileAbsolute, workspace));
  for (const imported of getImports(fileAbsolute, fileRelative, workspace, importCache)) {
    for (const literal of getRouteLiterals(imported.abs, workspace)) pool.add(literal);
  }
  return pool;
}

/**
 * Whether the pool shows this route.
 *
 * Exact match, or either string ending in the other. That second clause is for
 * composed routing: `router.use("/api")` plus `.get("/board")` serves
 * `/api/board` without writing it anywhere, and every route literal in this
 * repo happens to be whole only because this repo compares `url.pathname`
 * directly. A framework that composes is the common case elsewhere, and a
 * composed route reading as absent would be a loud wrong answer -- so partial
 * evidence resolves quiet, like every other doubt here.
 */
function poolShows(pool: Set<string>, route: string): boolean {
  if (pool.has(route)) return true;
  for (const literal of pool) {
    if (literal.length < 2) continue;
    if (route.endsWith(literal) || literal.endsWith(route)) return true;
  }
  return false;
}

/**
 * Every symbol a box names, for a language whose bodies can be read.
 *
 * A box standing for a feature lists several -- a static and the macro using
 * it -- and any one of them being reached satisfies the arrow. That is also
 * the whole of concept membership: a box's `refs` are the symbols whose
 * invocation counts as using it, and one caller naming any member is enough.
 */
/**
 * A label as one line, for a sentence that has to contain it.
 *
 * Box labels carry the newlines the author typed, which is right on a canvas and
 * wrong inside prose: a finding that quotes a four-line label breaks its own
 * sentence in half and the reader loses the thread of the accusation.
 */
/**
 * What a refuted `handles` claim says, in the words the reader thinks in.
 *
 * Two sentences at most, the bad outcome first and the line second. Both
 * directions are the same finding to a reader -- the picture and the dispatch
 * disagree -- but they are not the same *instruction*, so they get different
 * wording: an unlisted case is the diagram falling behind the code, and a
 * listed case with no arm is a case nobody handles.
 */
function handlesDetail(
  parsed: { path: string; symbol?: string },
  extra: readonly string[],
  missing: readonly string[],
  found: readonly string[],
  line: number,
): string {
  const routine = parsed.symbol ?? "this routine";
  const said = found.length > 0 ? found.join(", ") : "nothing";
  const parts: string[] = [];
  if (missing.length > 0) {
    parts.push(
      `This box says ${routine} handles ${list(missing)}, and it has no case for `
      + `${missing.length === 1 ? "that" : "those"}, and no default to fall through to.`,
    );
  }
  if (extra.length > 0) {
    parts.push(
      `${routine} also dispatches on ${list(extra)}, which this box does not list.`,
    );
  }
  /*
   * The evidence once, at the end.
   *
   * Both halves used to carry the file, the line and the case set, so a box
   * that was wrong in both directions printed them twice in one sentence --
   * which reads as the tool repeating itself and buries the instruction. What a
   * reader needs is the complaint, then the line, then what to do.
   */
  parts.push(
    `${parsed.path}:${line} dispatches on ${said}. Fix the box, or fix the routine.`,
  );
  return parts.join(" ");
}

/** `a`, `a and b`, `a, b and c` -- a list a person reads rather than a JSON array. */
function list(names: readonly string[]): string {
  if (names.length <= 1) return names.map((name) => `\`${name}\``).join("");
  const quoted = names.map((name) => `\`${name}\``);
  return `${quoted.slice(0, -1).join(", ")} and ${quoted[quoted.length - 1]}`;
}

function oneLine(label: string): string {
  return label.replace(/\s+/g, " ").trim();
}

/**
 * The red for an arrow the code reaches only through other steps
 * (2026-11-08): the rule, what was found, the hops, and both ways out as the
 * literal edit. Rule first and the edit spelled out, because the agent
 * reading it is often a small model, and #375's Haiku runs acted on a hint
 * only when it named the exact call.
 *
 * `route` is the whole way, both ends included: routines for `calls`, files
 * for `needs`. `sites` is how many calls the tail makes, all of them read.
 */
function notDirectSentence(word: "calls" | "needs", route: readonly string[], arrow: string, sites?: number): string {
  const [start, end] = [route[0]!, route[route.length - 1]!];
  const between = route.slice(1, -1);
  const hops = route.length - 1;
  const rule = word === "calls"
    ? `A calls arrow means a direct call. ${start} doesn't call ${end} directly`
      + (sites === undefined ? "" : sites === 1 ? " (its one call was read)"
        : sites === 2 ? " (both its calls were read)" : ` (all ${sites} of its calls were read)`)
    : `A needs arrow means an import written in the file. ${start} doesn't import ${end} directly`;
  return `${rule}; it gets there in ${hops} hop${hops === 1 ? "" : "s"}: ${route.join(" → ")}. `
    + (between.length <= 3
      ? `Draw ${list(between)} as ${between.length === 1 ? "a box" : "boxes"} between them`
      : `Draw the ${between.length} steps as boxes between them`)
    + `, or, if this arrow `
    + `is a summary on purpose, mark it: edit_diagram updates ${JSON.stringify([{ id: arrow, via: between }])}.`;
}

/**
 * Where a refuted routine's calls went, said of the head's file: none of them
 * there, or the ones that were landed on something the head cannot be (#430).
 */
/**
 * The calls through an interface, a trait or an override (#351), and those on
 * a value nothing could type, that a red counted as read, said so: each runs
 * a routine of the name it calls, and that is the whole of why it is not the
 * head.
 */
function throughDispatch(
  dispatched: number | undefined, untyped?: number,
  ruled?: { misfit?: number; inMacros?: number; cannotHold?: number }, head?: readonly string[],
): string {
  const parts: string[] = [];
  if (dispatched) {
    parts.push(dispatched === 1 ? "one through an interface or an override" : `${dispatched} through an interface or an override`);
  }
  if (untyped) parts.push(untyped === 1 ? "one on a value nothing could type" : `${untyped} on values nothing could type`);
  const one = (dispatched ?? 0) + (untyped ?? 0) === 1;
  const said = parts.length === 0 ? [] : [`${parts.join(", ")}, ${one ? "which runs" : "each running"} a method of the name it calls`];
  // A function handed in, a field, a method through an interface, whose type rules the head out (calls research 2026-11).
  if (ruled?.cannotHold) {
    said.push(`${ruled.cannotHold === 1 ? "one calls a value" : `${ruled.cannotHold} call values`} whose type the compiler says `
      + `cannot hold ${head && head.length > 0 ? head.join(" or ") : "it"}`);
  }
  // The calls ruled out by what they pass, or by what a macro's template writes (calls research 2026-11, `ruledOut`).
  if (ruled?.misfit) said.push(ruled.misfit === 1 ? "one passing arguments it does not take" : `${ruled.misfit} passing arguments it does not take`);
  if (ruled?.inMacros) {
    said.push(ruled.inMacros === 1 ? "one in a macro whose template never names it" : `${ruled.inMacros} in macros whose templates never name it`);
  }
  return said.length === 0 ? "" : ` (${said.join("; ")})`;
}

function landedBeside(elsewhere: ReadonlyArray<{ name: string; line: number }> | undefined, toPath: string, head: readonly string[]): string {
  if (!elsewhere || elsewhere.length === 0) return `none reaching ${toPath}`;
  const names = [...new Set(elsewhere.map((one) => one.name))];
  const lines = [...new Set(elsewhere.map((one) => one.line))].slice(0, 3);
  return `and the ${elsewhere.length === 1 ? "one" : "ones"} reaching ${toPath} `
    + `${elsewhere.length === 1 ? "lands" : "land"} on ${list(names)}, which ${names.length === 1 ? "is" : "are"} `
    + `not ${head.join(" or ")} (line${lines.length === 1 ? "" : "s"} ${lines.join(", ")})`;
}

/**
 * Whether an arrow's `via` names the hops the code was found taking (#375).
 *
 * The one marker for a summary drawn on purpose, whatever the word. An arrow
 * drawn as one step when the code takes several is told the route at draw
 * time; writing that route into `via` says "I know, this arrow is the whole
 * path", and the check then has the route to compare rather than a promise.
 * So it is compared, hop by hop, and a `via` naming some other route changes
 * nothing.
 *
 * A hop is written the way the board would write it: a routine by its name,
 * a file by its path or the tail of one, with or without the extension --
 * `src/helper.ts`, `helper.ts` and `helper` all name `src/helper.ts`, and
 * `load()` names `load`.
 */
export function viaNamesRoute(via: readonly string[] | undefined, route: readonly string[]): boolean {
  const between = route.slice(1, -1);
  if (!via?.length || via.length !== between.length) return false;
  return between.every((found, index) => {
    // `send()` names `send`: Haiku wrote hops that way in two of four runs.
    const written = via[index]!.trim().replace(/^\.\//, "").replace(/\(\s*\)$/, "");
    const bare = found.replace(/\.[A-Za-z0-9]+$/, "");
    return [found, bare].some((name) => name === written || name.endsWith(`/${written}`));
  });
}

/**
 * The names a box gives for its function, as `file` spells them (#451): a
 * board writes `dispatch` for a private `#dispatch`, and `spelledHere` is the
 * one place that reads it so.
 */
function symbolsOf(node: { ref?: string; refs?: string[] }, file: string, workspace: Workspace): string[] {
  const language = languageOf(file);
  if (!language) return [];
  const anchors = [node.ref, ...(node.refs ?? [])];
  const symbols = new Set<string>();
  for (const anchor of anchors) {
    const raw = anchor?.trim();
    if (!raw) continue;
    const { symbol } = parseRef(raw);
    if (!symbol) continue;
    const parsed = parseSymbol(symbol);
    // A garbled assertion is already reported by the node check; here it is
    // simply not a symbol worth searching for.
    // A route is not a name to search bodies for. Defensive rather than
    // load-bearing today -- a `/`-prefixed string cannot be an identifier, so
    // the search would come back empty -- but it was load-bearing when symbols
    // were matched as raw text and says outright what a route is not.
    if ("garbled" in parsed || routeOf(parsed.symbol)) continue;
    symbols.add(spelledHere(workspace.read(file), parsed.symbol, language));
  }
  return [...symbols];
}

/**
 * The owner the box's first named ref was written with, when it picks one
 * declaration of the name out of several: `Policy` in
 * `redirect.rs#Policy::redirect`. Confirming asks for that owner's own
 * declaration (`owner.ts`); refuting never looks at it (#409).
 */
function ownerOf(node: { ref?: string; refs?: string[] }, file: string): string | undefined {
  for (const anchor of [node.ref, ...(node.refs ?? [])]) {
    const raw = anchor?.trim();
    if (!raw) continue;
    const { path: target, symbol, owner } = parseRef(raw);
    if (!symbol) continue;
    return pickingOwner(owner, target || file);
  }
  return undefined;
}

/**
 * The symbols a box lists, grouped by the file they live in.
 *
 * Grouped because the self-support rule is a question about one file's text:
 * a box spanning `logging.rs` and `server.rs` is making two local claims, not
 * one that spans them.
 */
function membersByFile(
  node: { ref?: string; refs?: string[] },
  workspace: Workspace,
): Array<[{ path: string; absolute: string; language: Language }, string[]]> {
  const byFile = new Map<string, { file: { path: string; absolute: string; language: Language }; symbols: string[] }>();
  for (const anchor of [node.ref, ...(node.refs ?? [])]) {
    const raw = anchor?.trim();
    if (!raw) continue;
    const { path: target, symbol } = parseRef(raw);
    if (!symbol) continue;
    const parsed = parseSymbol(symbol);
    // A route is not a name to search bodies for. Defensive rather than
    // load-bearing today -- a `/`-prefixed string cannot be an identifier, so
    // the search would come back empty -- but it was load-bearing when symbols
    // were matched as raw text and says outright what a route is not.
    if ("garbled" in parsed || routeOf(parsed.symbol)) continue;
    const absolute = workspace.resolve(target);
    if (!absolute || workspace.stat(absolute) !== "file") continue;
    const language = languageOf(absolute);
    if (!language) continue;
    const entry = byFile.get(absolute)
      ?? { file: { path: target, absolute, language }, symbols: [] };
    const spelled = spelledHere(workspace.read(absolute), parsed.symbol, language);
    if (!entry.symbols.includes(spelled)) entry.symbols.push(spelled);
    byFile.set(absolute, entry);
  }
  return [...byFile.values()].map((entry) => [entry.file, entry.symbols]);
}

type SymbolEdgeVerdict = "reached" | "unreached" | "unreadable";

/**
 * What the body search found, and -- when it found nothing -- whether the
 * question it asked was the right one.
 *
 * `dataEnds` is the second half, and it is the difference between "these two
 * functions do not call each other" and "one of these ends is not a function at
 * all". A name declaring a struct, a static or a field has no body that calls
 * anything, so an end anchored at one turns a call search into a question the
 * code cannot answer either way (#133). The names are carried out so the reader
 * can be told which end to re-anchor.
 */
export interface SymbolEdgeResult {
  verdict: SymbolEdgeVerdict;
  dataEnds: string[];
}

/**
 * Does either end's function body reach the other, directly or in one hop?
 *
 * Both directions are tried and any evidence is enough: an arrow means these
 * two are connected, and the diagram's sense of direction is a reading of the
 * design rather than a claim about who calls whom.
 */
export function checkSymbolEdge(
  from: { file: string; path: string; symbols: string[] },
  to: { file: string; path: string; symbols: string[] },
  workspace: Workspace,
): SymbolEdgeResult {
  let asked = false;
  /*
   * Ends whose every name declares data rather than something that runs.
   *
   * Per end, not per name: a box listing `LOGGER` and `log_line` is answerable
   * through the callable one, and one static among several names does not make
   * the question a bad one. An end where *nothing* runs is different -- there is
   * no body on that side to search from, and the relationship it stands in is
   * almost always a type in a signature, a field, or an enclosing impl, none of
   * which is inside any body. That is the shape this exists to name, and it is
   * also what licenses the declaration search below.
   *
   * Collected while the search runs, because the search reads the same
   * declarations anyway -- and only ever read on the way out, when nothing was
   * found. A reached arrow does not care what shape its ends are.
   */
  const dataEnds: string[] = [];
  for (const [start, target] of [[from, to], [to, from]] as const) {
    const language = languageOf(start.file);
    if (!language) continue;
    const source = workspace.read(start.file);
    let runs = false;
    let declared = false;
    /*
     * Which of the far end's names this file may be searched for, which is
     * not always all of them.
     *
     * The search is a token match: does this body write the far end's name.
     * Inside one file that is the right standard and there is no second thing
     * the name could mean. Across files there is, and it is the failure both
     * earlier attempts at depth made in a different costume (ee3b29e): Flask
     * declares a nested `def decorator` inside `app_template_filter`, and an
     * arrow from `app.py#decorator` to `blueprints.py#app_template_filter`
     * came back **confirmed** -- on the strength of that body writing the word
     * `decorator`, which is its own, declared eight lines down, and has
     * nothing to do with the `decorator` in the other file. Six wrong
     * confirmations in one repository, and `measure:reach` is what found them.
     *
     * So a name the searching file declares **itself** is dropped from the
     * question. That is `call-scan.ts`'s own rule, arrived at the same way:
     * "a referee that cannot tell which of two same-named things is meant has
     * no business asking."
     */
    const askable = start.file === target.file
      ? target.symbols
      : target.symbols.filter((name) => declarationsOf(source, name, language).length === 0);
    for (const symbol of start.symbols) {
      const declarations = declarationsOf(source, symbol, language);
      if (declarations.length > 0) declared = true;
      if (declarations.some((one) => one.kind === "callable")) runs = true;
      /*
       * Nothing left to look for is a refusal, not an absence: the question
       * was about a name this file spells two ways, and `unreached` would be
       * an amber saying these two are unconnected on the strength of not
       * having asked.
       */
      if (askable.length === 0) continue;
      const verdict = reaches(source, symbol, askable, language, start.file !== target.file);
      if (verdict === undefined) continue;
      asked = true;
      if (verdict) return { verdict: "reached", dataEnds: [] };
    }
    /*
     * Only once the whole end has been read, and only when something there was
     * actually declared. A name the file does not declare at all is not data --
     * it is a missing symbol, which the node check reports on its own, and
     * calling it data here would be the report inventing a second diagnosis for
     * one mistake.
     */
    if (declared && !runs) dataEnds.push(start.symbols.join(" / "));
  }

  /*
   * Nothing calls anything, and one end is data -- so the call search was asked
   * of lines that cannot hold the answer. The declarations can (#144).
   *
   * Gated on an end being data, and deliberately so. Between two functions
   * "nothing calls the other" is a real answer, and letting a shared parameter
   * type confirm those arrows would trade the sharpest thing this engine says
   * for a weaker one. Where one end holds no code, there is nothing sharp to
   * lose: the alternative reading is not "these are unrelated", it is "we read
   * the wrong lines".
   */
  if (dataEnds.length > 0) {
    for (const [start, target] of [[from, to], [to, from]] as const) {
      const language = languageOf(start.file);
      if (!language) continue;
      const source = workspace.read(start.file);
      for (const symbol of start.symbols) {
        if (declarationMentions(source, symbol, target.symbols, language)) {
          return { verdict: "reached", dataEnds: [] };
        }
      }
    }
  }

  return { verdict: asked ? "unreached" : "unreadable", dataEnds };
}

/**
 * Whether edge A → B is backed by one of the five corroboration channels:
 * imports either way, a shared importer, a shared route string, the code graph.
 * Assumes both files are valid TS/JS files.
 *
 * An answer rather than a finding (#133). Every channel here confirms and none
 * refutes, so the only thing this can honestly report is whether one of them
 * fired -- and, when none did, which ones were even able to run. What to *do*
 * about that belongs to the caller, which is the only place that knows whether
 * the arrow claimed anything.
 */
type Corroboration = { confirmed: true } | { confirmed: false; detail: string };

function corroborates(
  fromRef: string,
  toRef: string,
  workspace: Workspace,
  importCache: ReadCache,
  sharedImporterCandidates: Map<string, string>,
  codeGraphOption?: CodeGraphOption,
): Corroboration {
  // Parse refs: keep only path, ignore symbol
  const { path: fromPath } = parseRef(fromRef);
  const { path: toPath } = parseRef(toRef);

  // Resolve both files (already validated above)
  const fromFileAbs = workspace.resolve(fromPath)!;
  const toFileAbs = workspace.resolve(toPath)!;

  // Channel 1: A imports B
  const importsFrom = getImports(fromFileAbs, fromPath, workspace, importCache);
  if (importsFrom.some((imp) => imp.abs === toFileAbs)) {
    return { confirmed: true };
  }

  // Channel 2: B imports A
  const importsTo = getImports(toFileAbs, toPath, workspace, importCache);
  if (importsTo.some((imp) => imp.abs === fromFileAbs)) {
    return { confirmed: true };
  }

  // Channel 3: Shared importer — any file C that imports both A and B
  // C = sharedImporterCandidates (hoisted from checkDrift)
  for (const [file, fileRel] of sharedImporterCandidates) {
    const fileImports = getImports(file, fileRel, workspace, importCache);
    if (
      fileImports.some((imp) => imp.abs === fromFileAbs)
      && fileImports.some((imp) => imp.abs === toFileAbs)
    ) {
      return { confirmed: true };
    }
  }

  /*
   * Channel 4: Shared route literal, one hop out. TypeScript only, and
   * deliberately not widened with the language gate that let this function see
   * Rust at all.
   *
   * The three channels above are `deps.ts`, and `deps.ts` answers only for
   * languages `licence.ts` has a corpus for. This one is a regex over string
   * literals that begin with a slash, and the only routing it was ever tried
   * against was a TypeScript one -- a licence is per language, and a channel
   * nobody has measured on Rust has not earned Rust. It would very likely fire
   * on `Router::new().route("/users", ..)`; "very likely" is the word this
   * whole file exists to refuse.
   *
   * So the gate widened three readers and left the fourth where it was
   * measured, and the amber below names only the channels that ran.
   */
  const routesReadable = licensedLanguage(fromPath) === "typescript"
    && licensedLanguage(toPath) === "typescript";

  if (routesReadable) {
    const fromRoutes = new Set([
      ...getRouteLiterals(fromFileAbs, workspace),
    ]);
    for (const imp of importsFrom) {
      for (const route of getRouteLiterals(imp.abs, workspace)) {
        fromRoutes.add(route);
      }
    }

    const toRoutes = new Set([
      ...getRouteLiterals(toFileAbs, workspace),
    ]);
    for (const imp of importsTo) {
      for (const route of getRouteLiterals(imp.abs, workspace)) {
        toRoutes.add(route);
      }
    }

    if ([...fromRoutes].some((route) => toRoutes.has(route))) {
      return { confirmed: true };
    }
  }

  // Channel 5: the code graph — precomputed whole-repo connectivity. It only
  // ever confirms, and it is consulted last, so with it off (or stale for
  // these files) the check behaves exactly as it did before the channel.
  if (codeGraphConfirms(codeGraphOption, wholeRef(fromPath), wholeRef(toPath))) {
    return { confirmed: true };
  }

  /*
   * No channel fires. Not a verdict -- the caller counts it -- but the sentence
   * comes from here, because this is the only place that knows which channels
   * actually ran: the route channel is TypeScript-only, and a message claiming
   * it had run is the same kind of untrue as the skip reason that replaced.
   */
  return {
    confirmed: false,
    detail: `nothing in ${fromPath} ${routesReadable
      ? "imports, is imported by, shares an importer with, or shares a route string with"
      : "imports, is imported by, or shares an importer with"} ${toPath}.`,
  };
}

/**
 * The code graph may confirm an arrow only when it is loaded and both endpoint
 * refs (file or directory) are untouched since the graph's commit. Anything
 * else is a "no", never an error: staleness falls back to the live channels.
 *
 * An endpoint has two refs and they are deliberately not the same one. The
 * *anchor* is what has to be untouched, and the *evidence* is what the graph
 * may speak from. For a file or a directory they are one path. For a glob they
 * are not: it is anchored to the directory it lists, because a file appearing
 * in or vanishing from that directory changes which files the box stands for
 * and the graph would not know -- while the evidence is only the files the
 * glob actually matches, because `*.ts` did not name the `.py` beside it.
 *
 * Strict about when it may speak, exact about what it speaks from.
 */
function codeGraphConfirms(
  option: CodeGraphOption | undefined,
  from: { anchor: string; evidence: string | readonly string[] },
  to: { anchor: string; evidence: string | readonly string[] },
): boolean {
  if (!option) return false;
  if (refIsStale(from.anchor, option.modified) || refIsStale(to.anchor, option.modified)) return false;
  return connects(option.graph, from.evidence, to.evidence);
}

/** The plain case: anchor and evidence are the same path. */
function wholeRef(ref: string): { anchor: string; evidence: string } {
  return { anchor: ref, evidence: ref };
}

/**
 * What an arrow endpoint anchors to, and what the graph may speak from.
 *
 * A glob is the only shape where those differ. It lists one directory, so the
 * evidence is exactly the entries matching the pattern -- not the directory,
 * which would let `src/mcp/*.ts` be confirmed through a `.py` file in a
 * subdirectory, on evidence the box never claimed.
 *
 * Three ways to have no evidence at all, and all of them read as "the graph
 * cannot answer this" rather than as an error:
 *
 * - a `*` outside the last path segment, which `globOf` refuses to list;
 * - a directory with more entries than `filesIn` will read, the same cap a
 *   node-level anchor is held to;
 * - a pattern matching nothing, where there is nothing to speak from.
 */
function edgeEndpoint(
  refPath: string,
  absolute: string,
  workspace: Workspace,
): { anchor: string; evidence: readonly string[] } | undefined {
  const glob = globOf(refPath);
  if (!glob) return undefined;
  const matched = filesIn(absolute, workspace, glob.pattern);
  if (matched === undefined || matched.length === 0) return undefined;
  const directory = glob.directory === "." ? "" : `${glob.directory}/`;
  return { anchor: glob.directory, evidence: matched.map((name) => `${directory}${name}`) };
}

/**
 * Coverage information from a board: what files it covers and how to test coverage.
 *
 * A board covers a file if a node ref resolves to that file, or a directory/glob
 * ref covers it. This logic is reused by checkDrift and computeHonestGaps to
 * keep interpretations in sync.
 *
 * Returns an object with onBoard map and a covered function for testing.
 */
export function boardCoverage(
  graph: { nodes: Array<{ ref?: string; refs?: string[]; state?: string }> },
  workspace: Workspace,
): {
  onBoard: Map<string, string>;
  covered: (absolute: string) => boolean;
  /**
   * The directory refs, absolute. `covered` answers for files beneath them and
   * so cannot answer about a directory itself -- a path does not start with
   * itself plus a separator. The completeness check needs exactly that
   * question: a box standing for the whole scope makes the claim unfalsifiable,
   * and it has to be refused rather than answered green.
   */
  directories: string[];
} {
  const onBoard = new Map<string, string>();  // absolute -> repo-relative
  const directories: string[] = [];

  for (const node of graph.nodes) {
    if (node.state === "external") continue;
    for (const ref of [node.ref, ...(node.refs ?? [])]) {
      const anchor = ref?.trim();
      if (!anchor) continue;
      const { path: target } = parseRef(anchor);
      // A glob names a directory's worth of files; treat its directory as
      // covering them, which is what the box is claiming.
      const glob = globOf(target);
      const resolved = workspace.resolve(glob ? glob.directory : target);
      if (!resolved) continue;
      const kind = workspace.stat(resolved);
      if (glob || kind === "directory") directories.push(resolved);
      else if (kind === "file") onBoard.set(resolved, target);
    }
  }

  const covered = (absolute: string) =>
    onBoard.has(absolute)
    || directories.some((directory) => absolute.startsWith(directory.replace(/[\\/]?$/, path.sep)));

  return { onBoard, covered, directories };
}

/**
 * What several checks of one repository may share, when one caller runs them
 * all (#311).
 *
 * `bench:planted` asks 1,661 arrows one board at a time. With nothing held
 * between them, every check re-read the same files and rebuilt the Rust module
 * tree: one clap arrow did 227 reads and 1,447 directory listings, the same
 * ones every time it was asked.
 *
 * Bound to one workspace **object**, and `checkDrift` refuses it for any
 * other. The crate layout sits under one fixed key in `read.configs`, so a
 * cache handed from one project to the next would resolve the second project's
 * modules against the first one's tree -- a wrong answer, not a slow one.
 * Identity rather than root path, so that a caller building a fresh workspace
 * per check cannot share one by accident either.
 *
 * For a script's run over files that do not change under it, never for the
 * long-lived server: a reading remembered across calls is a fact with a shelf
 * life, the rot this tool exists to catch. `check_drift` over MCP builds its
 * own per call, which is what passing nothing does.
 */
export interface CheckCache {
  readonly workspace: Workspace;
  readonly read: ReadCache;
  readonly reach: ReachCache;
  /**
   * Which methods some subclass declares again (#353). Held across checks
   * even with a referee, unlike `reach`: it is read from the text alone, and
   * a run of one arrow per board would otherwise walk the tree once an arrow.
   */
  readonly overrides?: Overrides;
  /** Where a routine is stored under another name (#351), read from the text alone like `overrides`. */
  readonly stored?: Stored;
}

export const newCheckCache = (workspace: Workspace): CheckCache => ({
  workspace,
  read: { imports: new Map(), configs: new Map() },
  reach: newReachCache(),
  overrides: overridesOf(workspace),
  stored: storedOf(workspace),
});

/**
 * Which methods some subclass declares again (#353), for `@calls`' closed
 * reading.
 *
 * The second walk of the whole tree, and bounded like the first: driven by
 * the tool, never by a ref. The names it looks for are the classes a call
 * landed in, read out of the code, and each only picks which walked files get
 * parsed. Walked on the first question, never on a board whose arrows never
 * ask one, and per check unless a `CheckCache` holds it -- for `ReadCache`'s
 * reason.
 */
function overridesOf(workspace: Workspace): Overrides {
  return overridesIn(() => {
    const rootAbsolute = workspace.resolve(".");
    const walked = rootAbsolute ? sourceFilesUnder(rootAbsolute, workspace, OVERRIDE_WALK_CAP) : undefined;
    if (!walked) return undefined;
    const sources: Array<{ source: string; language: Language }> = [];
    for (const absolute of walked) {
      const language = languageOf(absolute);
      if (!language || language === "rust") continue;
      // A file that would not read could hold the subclass: that is "cannot
      // tell", which answers yes, not a file skipped.
      try { sources.push({ source: workspace.read(absolute), language }); } catch { return undefined; }
    }
    return sources;
  });
}

/**
 * Where a routine is written so that it can run under another name (#351),
 * for `@calls`' closed reading of a call through an interface, a trait or an
 * override. The third walk of the whole tree, bounded and lazy like
 * `overridesOf`, and this one reads Rust too: a function handed on as
 * `Self::handle` or wrapped in a closure is as much a Rust shape as any.
 */
function storedOf(workspace: Workspace): Stored {
  return storedIn(() => {
    const rootAbsolute = workspace.resolve(".");
    const walked = rootAbsolute ? sourceFilesUnder(rootAbsolute, workspace, OVERRIDE_WALK_CAP) : undefined;
    if (!rootAbsolute || !walked) return undefined;
    const sources: StoredSource[] = [];
    for (const absolute of walked) {
      const language = languageOf(absolute);
      if (!language) continue;
      // A file that would not read could store anything: "cannot tell".
      try {
        sources.push({ file: path.relative(rootAbsolute, absolute).split(path.sep).join("/"), source: workspace.read(absolute), language });
      } catch { return undefined; }
    }
    return sources;
  });
}

export function checkDrift(
  board: BoardFile,
  workspace: Workspace,
  options?: {
    edges?: boolean;
    /**
     * Held across checks of this same workspace by a caller that runs many.
     * Absent means the check starts cold, which is every caller but the
     * measurement scripts. See `CheckCache`.
     */
    cache?: CheckCache;
    baseline?: BoardBaseline;
    /**
     * The repository's memory of where code moved to. Absent means the question
     * is not asked, which is what a caller with no git or no interest wants --
     * `followed` then comes back empty, exactly as it does when nothing moved.
     */
    trail?: Trail;
    coverage?: boolean;
    codeGraph?: CodeGraphOption;
    /**
     * Which files a source index has actually read. Absent means the gate is
     * off, not that nothing was read -- see `ledger.ts`.
     */
    ledger?: Ledger;
    /**
     * A live receiver resolver for `@calls`' closed-body absence check
     * (#233). Absent means that licence never fires, whatever
     * `licence.ts` says -- a body `callSitesIn` cannot fully place stays a
     * plain `receiver` refusal, the same silence it was before this axis
     * existed. `src/engine/referee.ts` is where a real one comes from and
     * holds it warm across checks; `scripts/check-drift.mjs` assembles a
     * wider one that answers for Python and Rust too.
     */
    closedBodyReferee?: ClosedBodyReferee;
  },
): DriftReport {
  // Before anything is read: a cache from another project would answer this
  // board's Rust questions out of that project's module tree. See `CheckCache`.
  if (options?.cache && options.cache.workspace !== workspace) {
    throw new Error("checkDrift: this cache belongs to another workspace; a cache is never shared between projects");
  }
  const findings: DriftFinding[] = [];
  const workItems: WorkItem[] = [];
  const promotions: Promotion[] = [];
  let checked = 0;
  let valuesChecked = 0;
  let valuesUnread = 0;
  let skipped = 0;
  let edgesChecked = 0;
  let edgesSkipped = 0;
  let anchorableEdges = 0;
  let excused = 0;
  let conceptAnchored = 0;
  let conceptBoxes = 0;
  let handDrawn = 0;
  const skippedWhy: SkipBreakdown<NodeSkipReason> = {};
  const edgesSkippedWhy: SkipBreakdown<EdgeSkipReason> = {};
  const unannotated: UnannotatedFinding[] = [];
  const unreadEdges: UnreadEdgeFinding[] = [];
  const unconfirmedEdges: UnconfirmedEdge[] = [];
  /** Closed run-time picks met on a `calls` arrow, by routine node and table (#375). */
  const picks = new Map<string, Omit<PickedAtRunTime, "missing">>();
  /** Every name a `calls` arrow from each node points at, to say which choices are drawn. */
  const callsDrawn = new Map<string, Set<string>>();
  const gated: GatedRed[] = [];
  /**
   * The arrow being checked's own kind question, for `recordEdge` to ask when
   * the gate withdraws a red (#463). Set per arrow once both ends are named,
   * cleared at the top of every arrow; see `KIND_BEHIND_A_WITHDRAWN_RED`.
   */
  let kindAfterWithdrawal: (() => LackingEnd | undefined) | undefined;
  /** Arrows read through a box marked external that is code here, and the sentence saying so (#366, #435). */
  const markedWrongly = new Map<string, string>();
  const assertions: AssertionTally = { checked: 0, downgraded: 0, unsupportedLanguage: 0 };
  const claims: ClaimTally = {
    closed: 0, closedHeld: 0, closedTestReaches: 0,
    handles: 0, handlesHeld: 0, handlesWithheld: [],
    complete: 0, completeHeld: 0,
    needs: 0, needsChecked: 0, needsWithheld: {},
    depends: 0, dependsChecked: 0, dependsWithheld: {},
    takes: 0, returns: 0, signatureConfirmed: 0, signatureWithheld: {},
    holds: 0, holdsConfirmed: 0, holdsWithheld: {},
    accesses: 0, accessesConfirmed: 0, accessesWithheld: {},
    conforms: 0, conformsConfirmed: 0, conformsWithheld: {},
    builds: 0, buildsConfirmed: 0, buildsWithheld: {},
    calls: 0, callsConfirmed: 0, callsWithheld: {}, callsNotClosed: {}, callsCompilable: 0, callsTypeAskable: 0, buildsCompilable: 0, buildsNotClosed: {}, buildsUnsettled: 0,
    feeds: 0, feedsConfirmed: 0, feedsWithheld: {},
    plannedWithheld: {},
    endsUnsettled: 0,
  };
  const closedBreaches: ClosedBreachFinding[] = [];
  const closedUnproven: ClosedUnprovenFinding[] = [];
  const closedUnusedDoors: ClosedUnusedDoorFinding[] = [];
  const undrawn: UndrawnFinding[] = [];
  const completeUnproven: CompleteUnprovenFinding[] = [];
  const garbledClaims: GarbledClaimFinding[] = [];
  const skipNode = (reason: NodeSkipReason) => {
    skipped += 1;
    skippedWhy[reason] = (skippedWhy[reason] ?? 0) + 1;
  };
  /**
   * Every exit from the arrow check goes through here, which is the point: a
   * skip that forgets to name its arrow is the bug this is fixing, and there is
   * no second place to forget it in.
   *
   * The nodes are optional because two of the reasons fire before an endpoint
   * has resolved to a box at all; the id is a worse name than the label but it
   * is never nothing.
   */
  const skipEdge = (
    reason: EdgeSkipReason,
    edge: { from: string; to: string; label?: string },
    fromNode?: { label: string },
    toNode?: { label: string },
  ) => {
    edgesSkipped += 1;
    edgesSkippedWhy[reason] = (edgesSkippedWhy[reason] ?? 0) + 1;
    unreadEdges.push({
      from: edge.from,
      to: edge.to,
      fromLabel: fromNode?.label || edge.from,
      toLabel: toNode?.label || edge.to,
      ...(edge.label ? { label: edge.label } : {}),
      reason,
    });
  };
  /** Shared by the box checks and the arrow checks: one read per file per run. */
  const importCache: ReadCache = options?.cache?.read ?? { imports: new Map(), configs: new Map() };
  /**
   * Bodies the reach walk has already read, for this check and no longer.
   *
   * Per check rather than module-level, for `ConfigCache`'s reason: this
   * process outlives a check, and a body read once and remembered forever is
   * a fact with a shelf life -- the exact rot this tool exists to catch. A
   * board's arrows cross the same handful of files over and over, so one
   * reading per file per check is most of what a cache can buy anyway.
   */
  const reachCache: ReachCache = options?.cache && !options.closedBodyReferee
    ? options.cache.reach
    // A body placed through one check's checker is not a reading another
    // check may reuse, so a referee always gets its own.
    : newReachCache();
  /**
   * The caller's "go to definition", handed to the reach walk when there is
   * one.
   *
   * Spread rather than passed as a possibly-`undefined` property, so a check
   * with no checker wired in hands `reachBetween` an options object with no
   * `declarationAt` in it at all -- which is the shape its own default is
   * written against, and the shape `measure:reach` deliberately runs in.
   */
  const declarationAsked = options?.closedBodyReferee?.declarationAt
    ? { declarationAt: options.closedBodyReferee.declarationAt.bind(options.closedBodyReferee) }
    : {};

  /** Which methods some subclass declares again (#353). See `overridesOf`. */
  const overrides = options?.cache?.overrides ?? overridesOf(workspace);
  /** Where a routine is stored under another name (#351). See `storedOf`. */
  const stored = options?.cache?.stored ?? storedOf(workspace);

  /**
   * Files the wiring behind a `@feeds` arrow could be in.
   *
   * A pipeline arrow's evidence is in neither endpoint: `readBoard`'s result
   * reaches `readGraph` inside a third function, in a file the board very often
   * does not draw at all (#127). So this is the one arrow check that looks
   * somewhere the diagram does not point -- the same licence `closed` boxes
   * have, and bounded the same way. `sourceFilesUnder` is driven by the tool
   * and takes no input: the two symbol names only filter what it found, so no
   * model-authored string turns into a search.
   *
   * Built once, on the first `@feeds` arrow, and never on a board without one.
   * Undefined means the walk gave up past its cap, which is a different answer
   * from finding nothing and is reported as one.
   */
  let feedsPool: FeedsCandidate[] | undefined | null = null;
  const feedsCandidates = (): FeedsCandidate[] | undefined => {
    if (feedsPool !== null) return feedsPool;
    const rootAbsolute = workspace.resolve(".");
    const walked = rootAbsolute ? sourceFilesUnder(rootAbsolute, workspace) : undefined;
    if (!rootAbsolute || walked === undefined) {
      feedsPool = undefined;
      return feedsPool;
    }
    feedsPool = walked.flatMap((absolute) => {
      const language = languageOf(absolute);
      if (!language) return [];
      const relative = path.relative(rootAbsolute, absolute).split(path.sep).join("/");
      return [{ path: relative, source: workspace.read(absolute), language }];
    });
    return feedsPool;
  };

  /**
   * File one verdict about one arrow.
   *
   * A `planned` arrow is the connection you want, not one you are claiming
   * exists. Absent corroboration is then the work, and corroboration is the
   * news that the work landed.
   *
   * Three outcomes rather than the old two, and the new one carries the whole
   * of #133. `confirmed` and `finding` are unchanged: something was proved, or
   * something was proved wrong. `unconfirmed` is the third thing that was
   * always happening and had nowhere to go -- the check looked and found
   * nothing -- and it is filed as a count instead of as a verdict, because
   * absence of evidence is not evidence, however amber it is painted.
   *
   * A `planned` arrow is the one place absence still speaks, and it says the
   * opposite thing: nobody is being accused, the sketch is simply ahead of the
   * code. So the work-item branch takes unconfirmed and finding alike.
   */
  const recordEdge = (
    edge: { from: string; to: string; state: string; claim?: ArrowClaim; label?: string },
    fromNode: { label: string },
    toNode: { label: string },
    outcome: EdgeOutcome,
  ) => {
    /*
     * The gate (#393). A red on a built arrow is put to the compiler here and
     * nowhere else, so every word goes through the same rule: see `gate.ts`.
     * A planned arrow's finding is a work item, not a red, and is left alone.
     */
    if (outcome.kind === "finding" && edge.state !== "planned" && accuses(outcome.finding.kind)) {
      const referee = options?.closedBodyReferee;
      const verdict = gateRed(outcome.rests, referee);
      gated.push({
        node: `${edge.from} -> ${edge.to}`,
        kind: outcome.finding.kind,
        outcome: verdict.stands ? "stands" : verdict.why,
        asked: verdict.asked,
        referee: referee !== undefined,
        ...(verdict.said ? { said: verdict.said } : {}),
      });
      /*
       * Withdrawn, and not because the compiler said the code does it: before
       * settling on "not sure", is an end plainly the wrong kind of thing for
       * the word (#463)? That answer rests on what the code writes, and it
       * takes the withdrawn red's place. The gate's entry above is kept, so a
       * first pass with no compiler still starts one, and a compiler's "it
       * does" withdraws the red without this being asked.
       */
      const lacking = !verdict.stands && verdict.why !== "compiler-says-it-does" && edge.claim
        ? kindAfterWithdrawal?.()
        : undefined;
      if (lacking && edge.claim && outcome.kind === "finding") {
        const { from, to, fromLabel, toLabel, fromRef, toRef } = outcome.finding;
        outcome = { kind: "finding", finding: {
          from, to, fromLabel, toLabel, fromRef, toRef,
          kind: "end-lacks-part",
          detail: (outcome.finding.detail.startsWith(FRESH) ? FRESH : "") + lackingSentence(
            edge.claim, lacking, { label: oneLine(fromLabel) || from }, { label: oneLine(toLabel) || to },
          ),
        }, rests: WRITTEN };
      } else if (!verdict.stands) {
        const answer = verdict.why === "compiler-says-it-does"
          ? `the compiler says it does${verdict.said ? `: ${verdict.said}` : ""}.`
          : verdict.why === "compiler-could-not-say"
            ? `${verdict.said ?? "the compiler gave no answer"}, so it is not called wrong.`
            : `that rests on ${verdict.unwritten ?? "something the code does not write down"}, and `
              + `${referee ? "no compiler can be asked about it" : "no compiler was running to check it"}.`;
        outcome = {
          kind: "unconfirmed",
          reason: verdict.why,
          detail: `${outcome.finding.detail.replace(/\s*$/, "")} But ${answer}`,
        };
      }
    }
    const note = markedWrongly.get(`${edge.from} -> ${edge.to}`) ?? "";
    const finding = outcome.kind === "finding"
      ? { ...outcome.finding, detail: outcome.finding.detail + note }
      : undefined;
    if (edge.state !== "planned") {
      // Stamped here rather than at each construction site: this is the one
      // place that still holds the edge itself, and the ids name the arrow on
      // the canvas while the finding's paths name the evidence.
      if (finding) edges.push({ ...finding, node: `${edge.from} -> ${edge.to}` });
      if (outcome.kind === "unconfirmed") {
        unconfirmedEdges.push({
          from: edge.from,
          to: edge.to,
          fromLabel: fromNode.label || edge.from,
          toLabel: toNode.label || edge.to,
          ...(edge.label ? { label: edge.label } : {}),
          reason: outcome.reason,
          detail: outcome.detail + note,
        });
      }
      return;
    }
    const claim = `${fromNode.label || edge.from} -> ${toNode.label || edge.to}`;
    if (outcome.kind !== "confirmed") {
      workItems.push({
        node: `${edge.from} -> ${edge.to}`,
        label: claim,
        /*
         * `unsupported-edge` survives here and only here. On a built arrow it
         * was an accusation and is now a count; on a `planned` one it is the
         * plan-first flow working exactly as designed -- the connection you
         * drew has not landed yet -- which is news the board asked for.
         *
         * `built-backwards` arrives by the same door and says the sharper
         * version of the same thing: not "nothing landed" but "something did,
         * and it goes the other way". A work item rather than a finding because
         * the news is still that the plan is not built, and because a build must
         * not fail over a sketch however the code around it turned out.
         */
        kind: outcome.kind === "finding" ? outcome.finding.kind : "unsupported-edge",
        detail: outcome.kind === "finding" ? outcome.finding.detail : outcome.detail,
      });
    } else {
      promotions.push({
        node: `${edge.from} -> ${edge.to}`,
        label: claim,
        detail: "the code now connects these, so this is no longer planned."
          /*
           * `feeds` only, and it used to be both (#124). The warning exists
           * because a promoted claim had been read by nothing and the run after
           * was the first that would look at it, so "built now" and then
           * "backwards" a turn later read as the tool changing its mind (#123).
           * A `needs` arrow is now read on the way in -- that is what holds the
           * promotion back when the code went the other way -- so by the time a
           * promotion is offered its direction is either confirmed or one the
           * next run cannot answer either. There is no pending question left to
           * warn about. `feeds` has no such check and keeps the line.
           */
          + (edge.claim === "feeds"
            ? " Its @feeds is read for the first time on the next check."
            : ""),
        ...(edge.claim ? { claim: edge.claim } : {}),
      });
    }
  };

  const graph = readGraph(board);
  // A board describing a protocol or another project makes no claims about this
  // tree, so every box on it is excused rather than reported as unannotated.
  const concept = graph.describes === "concept";
  /**
   * Boxes with a name their file does not have, by id (#382). An arrow needs
   * both ends found before it may be called wrong: one whose end the box
   * check could not find is asking about a name no reader will find either,
   * and "every call in_vec makes was checked, none reaching money.rs" was
   * said about `Money::new`, which is in money.rs.
   */
  const unfoundEnds = new Set<string>();

  for (const node of graph.nodes) {
    if (node.provenance !== "recorded") {
      handDrawn += 1;
      continue;
    }
    if (concept) {
      conceptBoxes += 1;
      if (node.state !== "external" && pointsHere([node.ref, ...(node.refs ?? [])], workspace)) {
        conceptAnchored += 1;
      }
    }
    if (concept || node.state === "external") {
      excused += 1;
      continue;
    }
    const declared = node.ref?.trim();
    // Every anchor the box claims, in order, with the primary first. A box that
    // stands for a feature spread across files is clean only when all of them
    // hold, and each reports on its own so the reader learns which one broke.
    const anchors = [declared || refFromLabel(node.label), ...(node.refs ?? [])]
      .map((entry) => entry?.trim())
      .filter((entry): entry is string => Boolean(entry));
    if (anchors.length === 0) {
      // Named only on request. Concept boards and `external` boxes never reach
      // here -- they were excused above -- so this list is exactly the boxes
      // that claim to be about this repo and say nothing about where.
      if (options?.coverage) unannotated.push({ node: node.id, label: node.label });
      skipNode("no-ref");
      continue;
    }

    // Counted once per box, not once per anchor: the numbers are about how much
    // of the diagram was read, and a box is one thing on the diagram.
    let anyChecked = false;
    /** Why the last anchor could not be read, for the count if none could. */
    let unread: NodeSkipReason = "ref-outside-repo";
    for (const anchor of anchors) {
      const isDeclared = anchor === declared || (node.refs ?? []).includes(anchor);
      const result = inspect(
        node,
        anchor,
        isDeclared ? "recorded" : "inferred",
        workspace,
        assertions,
        importCache,
      );
      if (typeof result === "object" && "skip" in result) {
        unread = result.skip;
        continue;
      }
      anyChecked = true;

      if (node.state === "planned") {
        if (result === "ok") {
          promotions.push({
            node: node.id,
            label: node.label,
            ref: anchor,
            detail: `${anchor} exists now, so this is no longer planned.`,
          });
        } else if (result.kind === "unresolvable-ref") {
          // Not a thing waiting to be built: the ref is malformed or escapes the
          // root, and writing the code would not make it resolve.
          findings.push(result);
        } else {
          workItems.push({
            node: node.id,
            label: node.label,
            ref: anchor,
            kind: result.kind,
            detail: result.detail,
          });
        }
        continue;
      }

      if (result !== "ok") {
        findings.push(result);
        if (isDeclared && UNFOUND_KINDS.has(result.kind)) unfoundEnds.add(node.id);
      }
    }
    // Every anchor was unreadable. One box, one count, and the reason is the
    // one the last anchor gave rather than a stand-in: a directory too large to
    // read and a label pointing outside the tree used to be counted as the same
    // thing, which made the breakdown say something that had not happened.
    if (anyChecked) checked += 1;
    else skipNode(unread);

    /*
     * A concept box has to hold together.
     *
     * Listing several symbols is how a box says "these are the ways to use
     * this thing", and it is what lets one arrow into the box be satisfied by
     * any one member. That generosity has a hole: cut the deepest call and
     * every caller still calls a listed member, so the arrows stay green while
     * the concept has been hollowed out.
     *
     * So a member that runs has to name another member. The claim is not
     * trusted, it is checked -- every turn, like everything else.
     */
    for (const [file, members] of membersByFile(node, workspace)) {
      for (const orphan of unsupportedMembers(workspace.read(file.absolute), members, file.language)) {
        findings.push({
          node: node.id,
          label: node.label,
          ref: `${file.path}#${orphan}`,
          kind: "unsupported-member",
          provenance: "recorded",
          detail:
            `${orphan} is listed as part of this box, and its body names none of `
            + `${members.filter((other) => other !== orphan).join(", ")}.`,
        });
      }
    }

    /*
     * Numbers the label states about the code (#142).
     *
     * A ref going stale is reported; a *label* going stale never was. Change a
     * slab from 2048 to 4096 and the box saying 2048 is now lying, while the
     * ref still resolves, the arrows still hold and the report is clean --
     * ordinary documentation rot, living inside a tool built to prevent it.
     *
     * What makes this checkable and a regex over prose not is that the claim is
     * *declared*. Nothing is inferred out of a sentence, so nothing can be
     * misread out of one: `Token(2)..Token(2050)` beside it stays prose and
     * stays unchecked, which is right, because 2050 is the author's arithmetic
     * and appears in no file.
     *
     * Read from the file's numeric literals rather than its text, which is the
     * whole difference between this and a search. `src/lib.rs` says "255 chefs"
     * in a comment nine lines above the `ThreadPool::new(255)` that means it, so
     * a text search would keep the claim green after the real number changed.
     */
    for (const value of node.values ?? []) {
      /*
       * Only the anchors the box actually declares, and any one of them will do.
       * A box spread across files states one fact about the thing it draws, not
       * one fact per file -- and a label-derived anchor is a guess about where
       * the box points, which is not enough to call somebody's number wrong.
       */
      const files = [declared, ...(node.refs ?? [])]
        .map((entry) => entry?.trim())
        .filter((entry): entry is string => Boolean(entry));
      let held = false;
      /** The anchors that could actually be read, for the sentence. */
      const read: string[] = [];
      for (const anchor of files) {
        const { path: target, symbol } = parseRef(anchor);
        const absolute = workspace.resolve(target);
        if (!absolute || workspace.stat(absolute) !== "file") continue;
        const language = languageOf(absolute);
        if (!language) continue;
        const parsed = symbol === undefined ? undefined : parseSymbol(symbol);
        const named = parsed && !("garbled" in parsed) && !routeOf(parsed.symbol)
          ? parsed.symbol
          : undefined;
        /*
         * The narrowest thing the box points at, which is what decides whether
         * this claim is worth anything.
         *
         * A box anchored at a symbol is asking about that declaration; a box
         * anchored at a bare file is asking about the file, and gets the weaker
         * answer it asked for. That is the same bargain `missing-symbol` has
         * always struck, and here it is the difference between catching the
         * motivating case and missing it -- `src/lib.rs` holds `2048` five
         * times over, so only the narrowed question notices when the one this
         * box is about becomes 4096.
         */
        const source = workspace.read(absolute);
        const numbers = named === undefined
          ? numbersIn(source, language)
          : numbersInSymbol(source, spelledHere(source, named, language), language);
        // No grammar, or a name this file does not declare: no answer, never a
        // no. The missing name is already the node check's own finding.
        if (!numbers) continue;
        read.push(anchor);
        if (numbers.has(value.value)) { held = true; break; }
      }
      if (read.length === 0) {
        // A directory ref, a language with no reader, a file that is gone. The
        // ref checks above already said so; this stays quiet rather than
        // reporting the same gap twice in different words.
        valuesUnread += 1;
        continue;
      }
      valuesChecked += 1;
      if (held) continue;
      findings.push({
        node: node.id,
        label: node.label,
        ref: read[0]!,
        kind: "stale-number",
        provenance: "recorded",
        detail:
          `this box says ${value.name}=${value.written}, and ${read.join(" or ")} `
          + `no longer uses ${value.written}. Either the code moved on and the `
          + `label is stale, or the number was never this one.`,
      });
    }

    /*
     * A marked value nothing can check, said out loud rather than ignored.
     *
     * The rule `claim.ts` exists to state: a claim nobody judges reads exactly
     * like a claim that passed. `@default=utf-8` looks checked and is not, so a
     * board carrying one is told, the turn it is written.
     */
    for (const written of node.valuesGarbled ?? []) {
      garbledClaims.push({
        on: "box",
        label: node.label || node.id,
        written,
        detail: valueClaimError(written),
      });
    }
  }

  /*
   * What the board stopped saying.
   *
   * Every other check reads the board as it is, so removing a box removes the
   * findings about it: measured on this repo, deleting one box dropped the refs
   * checked from 12 to 11 and the edges from 13 to 11, and reported nothing. The
   * quietest possible diagram is an empty one.
   *
   * Matching is on the semantic node id, not the element id: regeneration writes
   * new elements and keeps node ids, so anything keyed on elements would call
   * every redraw a deletion. A node still present with a different ref is not a
   * deletion either -- the ordinary checks own that.
   */
  const deleted: DeletedClaimFinding[] = [];
  const deletedEdges: DeletedEdgeFinding[] = [];
  const baseline = options?.baseline?.committed();
  let baselineGraph: RecoveredGraph | undefined;
  if (baseline) {
    baselineGraph = readGraph(baseline);
    const live = new Set(graph.nodes.map((node) => node.id));
    for (const was of baselineGraph.nodes) {
      if (was.provenance !== "recorded" || was.state === "external") continue;
      const ref = was.ref?.trim();
      if (!ref || live.has(was.id)) continue;
      const { path: target } = parseRef(ref);
      const absolute = workspace.resolve(target);
      // The code went with it, so the board is telling the truth. Say nothing --
      // this silence is as load-bearing as the finding.
      if (!absolute || workspace.stat(absolute) === "missing") continue;
      deleted.push({
        node: was.id,
        label: was.label,
        ref,
        kind: "deleted-claim",
        detail: `${was.label || was.id} (${target}) was removed from the diagram, but `
          + "that file still exists. Committing the diagram makes the removal final.",
      });
    }
  }

  /*
   * What the board claims, read but not judged.
   *
   * Its own pass, deliberately outside the corroboration block below, because a
   * claim is not a corroboration question. Edge checking is off on a concept
   * board and can be switched off outright; a word that means nothing is still a
   * word that means nothing, and the turn it is written is the only turn its
   * author is still there to fix it.
   */
  for (const edge of graph.edges) {
    if (edge.claim) claims[edge.claim] += 1;
    if (edge.claimGarbled !== undefined) {
      const fromNode = graph.nodes.find((node) => node.id === edge.from);
      const toNode = graph.nodes.find((node) => node.id === edge.to);
      garbledClaims.push({
        on: "arrow",
        label: `${fromNode?.label || edge.from} → ${toNode?.label || edge.to}`,
        written: edge.claimGarbled,
        detail: arrowClaimError(edge.claimGarbled),
      });
    }
  }
  for (const node of graph.nodes) {
    if (node.claimGarbled === undefined) continue;
    garbledClaims.push({
      on: "box",
      label: node.label || node.id,
      written: node.claimGarbled,
      detail: boxClaimError(node.claimGarbled),
    });
  }
  if (graph.completeGarbled !== undefined) {
    garbledClaims.push({
      on: "board",
      label: graph.title || "this board",
      written: graph.completeGarbled,
      detail: "A board's completeness claim is the directory it is complete about, as a string -- "
        + `complete: "src/engine". ${graph.completeGarbled} is not one, so nothing read it.`,
    });
  }

  /*
   * `handles` boxes: what cases a routine dispatches on.
   *
   * Cheap in the way `closed` is expensive. The claim names one routine, so the
   * evidence is the file the box already points at -- no walk, no second file,
   * and nothing outside the diagram. It is the whole reason this word could
   * ship on the per-turn path without a flag: a box that claims it costs one
   * parse of a file the missing-symbol check has already read.
   *
   * `external` and `planned` are excused exactly as they are for `closed`, and
   * for the same two different reasons: there is no code of ours to read, and a
   * claim on a routine nobody has written yet is a specification rather than a
   * transcription. The gate releases itself when the box promotes.
   */
  const handlesBoxes = graph.nodes.filter(
    (node) => node.claim && isHandlesClaim(node.claim) && node.provenance === "recorded"
      && node.state !== "external" && node.state !== "planned",
  );
  for (const node of handlesBoxes) {
    if (concept) break;
    const claim = node.claim;
    if (!claim || !isHandlesClaim(claim)) continue;
    claims.handles += 1;
    const label = node.label || node.id;

    const anchor = node.ref?.trim();
    const parsed = anchor ? parseRef(anchor) : undefined;
    /*
     * A routine, named. `handles` is about one dispatch, and a box anchored at
     * a whole file cannot say which routine in it -- so this refuses rather
     * than picking the file's only dispatch, which would hold until somebody
     * added a second one and then start refusing for a reason nobody could see.
     */
    if (!parsed?.symbol) {
      claims.handlesWithheld.push({ label, why: "no-body", detail: anchor ?? "(no ref)" });
      continue;
    }
    const resolved = workspace.resolve(parsed.path);
    const source = resolved && workspace.stat(resolved) === "file"
      ? workspace.read(resolved)
      : undefined;
    if (source === undefined) {
      // The missing-file and missing-symbol checks have already said so, and
      // saying it twice about one box is how a report stops being read.
      claims.handlesWithheld.push({ label, why: "no-body", detail: parsed.path });
      continue;
    }
    const language = languageOf(parsed.path);
    if (!language) {
      claims.handlesWithheld.push({ label, why: "no-grammar", detail: parsed.path });
      continue;
    }

    /*
     * The licence, at the last gate before the accusation and nowhere earlier.
     *
     * An unlicensed language still gets the whole reading -- the dispatch is
     * found, the cases are compared, a match is counted as held. What it does
     * not get is the *red*, because finding a name is the same evidence
     * whoever reads it while an absence is a claim about the whole of
     * something. That is the rule `licence.ts`'s header states and the one
     * #195 was a violation of.
     *
     * As measured, this is `yes` in TypeScript and `no` in TSX, JavaScript,
     * Rust and Python. Rust is the square #206 predicted would be strongest.
     */
    const reading = checkHandles(source, spelledHere(source, parsed.symbol, language), claim.cases, language, claim.of);
    if (reading.verdict === "wrong" && !mayAccuse("handles", language)) {
      claims.handlesWithheld.push({ label, why: "unlicensed", detail: language });
      continue;
    }
    if (reading.verdict === "withheld") {
      claims.handlesWithheld.push({
        label,
        why: reading.why,
        ...(reading.detail !== undefined ? { detail: reading.detail } : {}),
      });
      continue;
    }
    if (reading.verdict === "held") {
      claims.handlesHeld += 1;
      continue;
    }

    findings.push({
      node: node.id,
      label,
      ref: anchor ?? "",
      kind: "mishandled-box",
      provenance: "recorded",
      detail: handlesDetail(parsed, reading.extra, reading.missing, reading.found, reading.line),
    });
  }

  /*
   * `closed` boxes: the one check here that reads files the board never names.
   *
   * Everything else in this file is bounded by the diagram -- a box names a
   * file, an arrow names two. A `closed` box makes a claim about *every* file in
   * the repository, so proving it means walking the tree, and that walk is
   * exactly the cost this file otherwise goes out of its way to avoid.
   *
   * So it is paid only by the boards that ask for it: no `closed` box, no walk.
   * One walk covers however many closed boxes a board carries, and it is the
   * same walk the coverage suggestion already uses, cap and skip list included.
   *
   * `external` and `planned` are both excused, and not for the same reason. An
   * external box stands for code that is not ours; there is no tree to walk. A
   * `planned` box stands for a directory that does not exist yet, and its
   * `closed` is the boundary the subsystem is *meant* to hold once built -- the
   * same shape of statement `needs` makes on a planned arrow, and gated the same
   * way (#123). Grading it now would read the absent directory as "not a
   * directory" and file an `open-box` regression against work nobody has started,
   * which is the one thing `planned` exists to prevent: a build must not fail
   * because somebody sketched next week's subsystem. The gate releases itself --
   * the directory landing promotes the box to `built`, and the very next run
   * checks the claim for real.
   */
  const closedBoxes = graph.nodes.filter(
    (node) => node.claim && isClosedClaim(node.claim) && node.provenance === "recorded"
      && node.state !== "external" && node.state !== "planned",
  );
  if (closedBoxes.length > 0 && !concept) {
    const rootAbsolute = workspace.resolve(".");
    const walked = rootAbsolute ? sourceFilesUnder(rootAbsolute, workspace) : undefined;
    const relative = (absolute: string) =>
      rootAbsolute ? path.relative(rootAbsolute, absolute).split(path.sep).join("/") : absolute;
    /*
     * The walk plus whatever the ledger knows about the places the walk will not
     * go.
     *
     * `sourceFilesUnder` skips dotted directories and the vendored ones outright,
     * and says nothing about having done so. For every other caller that is a
     * sensible tidiness rule; for this one it is a hole, because a script in a
     * hidden directory can import straight into the box and the box would go
     * green on a walk that never opened it. The ledger is a second tool's list of
     * what is in there, so those files get read after all -- and if one of them
     * reaches in, that is a breach with a line number, not a shrug.
     *
     * Additive only. A file the ledger has never heard of is not held against
     * `closed`: we read the text ourselves and absence of an import in it is our
     * own evidence, not graphify's. See `ledgerAdditions`.
     */
    const walkedRelative = (walked ?? []).map(relative);
    const files = walked === undefined
      ? walkedRelative
      : [...walkedRelative, ...ledgerAdditions(options?.ledger, walkedRelative, workspace)];

    for (const node of closedBoxes) {
      claims.closed += 1;
      const anchor = node.ref?.trim();
      const target = anchor ? parseRef(anchor).path : undefined;
      const resolved = target ? workspace.resolve(target) : undefined;

      /*
       * A `closed` box has to stand for a directory. Anything else is a claim
       * about a set with one thing in it, which is not what anybody means by
       * closed, and it is refused rather than answered -- reading it as "nobody
       * imports this file" would quietly turn a boundary claim into a
       * dead-code claim.
       */
      if (!target || !resolved || workspace.stat(resolved) !== "directory") {
        findings.push({
          node: node.id,
          label: node.label || node.id,
          ref: anchor ?? "",
          kind: "open-box",
          provenance: "recorded",
          detail: anchor
            ? `@closed says nothing outside this directory reaches in, and ${target} is not a `
              + "directory. Point the box at a directory, or drop the claim."
            : "@closed needs a directory to be about, and this box has no ref.",
        });
        continue;
      }

      const verdict = checkClosed(
        target,
        node.claim && isClosedClaim(node.claim) ? node.claim.through : [],
        files,
        workspace,
        (file) => TEST_FILE.test(file),
        importCache.configs,
        walked === undefined,
      );
      claims.closedTestReaches += verdict.fromTests.length;

      if (verdict.breaches.length > 0) {
        /*
         * One finding per box, not per breach.
         *
         * Twenty imports into a subsystem is one broken boundary, and twenty
         * rows saying so is how a report stops being read. The worst offender
         * is named in full and the rest are counted; `--details` has them all.
         */
        const [first, ...rest] = verdict.breaches;
        findings.push({
          node: node.id,
          label: node.label || node.id,
          ref: anchor ?? target,
          kind: "open-box",
          provenance: "recorded",
          detail: `${first!.file} line ${first!.line} imports "${first!.specifier}", reaching `
            + `${first!.into} inside ${target}`
            + (rest.length > 0 ? `, and ${rest.length} more ${rest.length === 1 ? "import does" : "imports do"} the same` : "")
            + ". Add it to the box's doors, or stop reaching in.",
        });
        closedBreaches.push(
          ...verdict.breaches.map((breach) => ({ node: node.id, label: node.label || node.id, ...breach })),
        );
        continue;
      }

      /*
       * No breach found is not the same sentence as closed.
       *
       * The claim is about every file there is, so it holds only if every file
       * was read to the end. A walk that quietly skipped what it could not parse
       * would paint the box green on the strength of files nothing opened, which
       * is the one thing this tool exists not to do. Unproven is reported as a
       * gap rather than as a failure: the board is not wrong, it is unchecked.
       */
      if (verdict.capped || verdict.unread.length > 0) {
        closedUnproven.push({
          node: node.id,
          label: node.label || node.id,
          ref: anchor ?? target,
          unread: verdict.capped ? [] : verdict.unread,
          capped: verdict.capped,
        });
        continue;
      }
      claims.closedHeld += 1;
      if (verdict.unusedDoors.length > 0) {
        closedUnusedDoors.push({
          node: node.id,
          label: node.label || node.id,
          doors: verdict.unusedDoors,
        });
      }
    }
  }

  // Edge checking: check each generated edge for corroboration
  const edges: EdgeDriftFinding[] = [];



  if (options?.edges !== false && !concept) {
    const nodeById = new Map<string, typeof graph.nodes[0]>();
    for (const node of graph.nodes) {
      nodeById.set(node.id, node);
    }

    // Build shared importer candidates once per board:
    // every recorded-ref code file + their direct imports (one hop out)
    const sharedImporterCandidates = new Map<string, string>();  // absolute path -> repo-relative path
    for (const node of graph.nodes) {
      const nodeRef = node.ref?.trim();
      if (!nodeRef) continue;
      const { path: nodePath } = parseRef(nodeRef);
      const resolved = workspace.resolve(nodePath);
      if (resolved && workspace.stat(resolved) === "file") {
        sharedImporterCandidates.set(resolved, nodePath);
      }
    }

    // Expand with direct imports (one hop) — for imported files, use their repo-relative path
    for (const [file, fileRel] of sharedImporterCandidates) {
      const fileImports = getImports(file, fileRel, workspace, importCache);
      for (const imp of fileImports) {
        if (!sharedImporterCandidates.has(imp.abs)) {
          sharedImporterCandidates.set(imp.abs, imp.rel);
        }
      }
    }

    for (const edge of graph.edges) {
      /*
       * Skip on how the endpoints were resolved, not on who drew the arrow.
       *
       * An arrow bound at both ends points at two shapes and keeps pointing at
       * them when either one moves, whoever drew it -- so a hand-drawn bound
       * arrow between two generated nodes is exactly as precise a claim as a
       * generated edge, and that is the diagram-driven-development case: you
       * sketch the connection you want between components that already exist.
       * Keying on authorship skipped it silently.
       *
       * `nearest` stays skipped. Those endpoints were matched to whichever shape
       * they landed close to, which is an observation about geometry rather than
       * a claim about the design.
       */
      // Resolved before the first skip rather than after it: these are two map
      // lookups with no side effects, and doing them up here is what lets every
      // exit below name the arrow by its box labels instead of its raw ids.
      const fromNode = nodeById.get(edge.from);
      const toNode = nodeById.get(edge.to);
      // The last arrow's kind question must never answer for this one (#463).
      kindAfterWithdrawal = undefined;

      /*
       * An arrow carrying a claim is a question somebody asked on purpose, and
       * every exit from here has to answer it -- with a verdict, or with the
       * reason there is none.
       *
       * Skipping is ordinarily right and ordinarily quiet: an arrow the checker
       * cannot read is not news. A *claimed* arrow is the exception, because
       * silence in reply to a question reads as "checked, and fine". The gates
       * below all fire before either checker is reached, so without this the
       * claim would never be counted at all -- and the very first claim written
       * by hand, on an arrow that looks right on screen, would report success.
       *
       * Both words come through here, into their own tally.
       *
       * A `planned` arrow is exempt from that tally and not from the question
       * (#129). It makes no claim about today, so counting it among the live
       * ones would say the board is going unchecked when it is the code that
       * has not arrived -- but the exemption used to be silence, and silence is
       * the one answer #113 ruled out. A plan whose ends do not exist yet was
       * skipped without a word, so a plan built at the wrong path read exactly
       * like a plan nobody had started: no findings, no arrows checked, exit 0.
       *
       * So it goes to `plannedWithheld` instead, which is coverage rather than
       * accusation, and stays out of every count that opens a notice.
       */
      const claimed = edge.claim !== undefined && edge.state !== "planned";
      /** The same claim, on an arrow the code has not reached yet. */
      const plannedClaim = edge.claim !== undefined && edge.state === "planned";
      /** Where an unanswered claim on this arrow gets counted. */
      const withheld = edge.claim === "feeds" ? claims.feedsWithheld : claims.needsWithheld;
      /**
       * A claim on a plan that nothing could read, counted as coverage.
       *
       * Its own function because it is wanted in two shapes of place: the gates
       * below, which skip before any checker is reached, and the two further
       * down where a checker was reached and could not read the files. A live
       * claim is already counted by then -- `checkNeeds` and the `feeds` block
       * both answer before those -- and a plan's is not, because neither of
       * them counts a plan.
       */
      const notePlannedClaim = (reason: EdgeSkipReason) => {
        if (!plannedClaim) return;
        claims.plannedWithheld[reason] = (claims.plannedWithheld[reason] ?? 0) + 1;
      };
      /**
       * Skip the arrow, and say what became of any claim it carried: a live one
       * into its word's tally, a plan's into the plan's.
       */
      const skipClaimedEdge = (reason: EdgeSkipReason) => {
        if (claimed) withheld[reason] = (withheld[reason] ?? 0) + 1;
        else notePlannedClaim(reason);
        skipEdge(reason, edge, fromNode, toNode);
      };

      if (edge.endpoints === "nearest") {
        skipClaimedEdge("ends-not-bound");
        continue;
      }

      // Both endpoints must exist, be recorded, have refs
      if (!fromNode || !toNode) {
        skipClaimedEdge("endpoint-missing");
        continue;
      }

      /*
       * An arrow into something deliberately outside the repo stops here: there
       * is no code at the far end, so no channel has anything to compare and
       * saying so would be noise rather than a finding.
       *
       * **Unless the box points at code here, whatever it is marked.** A ref
       * whose file is in this repository and declares the name is code, and an
       * arrow touching it is a question about code like any other. The
       * `external` mark has two histories and neither survives this:
       *
       * - A box anchored at its **door** (#272) -- the routine here that talks
       *   to the outside thing -- was read already. It still is: a door is a
       *   routine declared here.
       * - Every other in-repo ref was read piecemeal: a class since #366, a
       *   whole file since #435 (confirm-only), and a function, method or
       *   value never. Haiku marks real code external -- all of drizzle's
       *   `session.ts`, httpx's `HTTPTransport.handle_request`, trio's
       *   `_abc.py` members -- and 22 wrong arrows on the planted bench went
       *   unread behind the mark, in nine projects and all three languages.
       *
       * The mark is not a fact about the code, and the ref is. So the box is
       * read like a built one, red included, and the arrow carries a sentence
       * saying the mark is wrong, so the author learns why it was read. #435's
       * confirm-only rule for a file ref ("Browser" against `src/client.ts`
       * may stand for more than the file shows) is gone with it: the box
       * points at that file, and an arrow the file does not answer is wrong
       * about the box as drawn. The user decided this on 2026-11-24 -- the
       * external label is obsolete for a ref into the repo.
       *
       * What stays skipped is exactly what is not code here: no ref, a ref
       * outside the repository, a file that is not there, a directory or a
       * pattern, and a name the file does not declare (read from the
       * structure, `declaredShapes`, never from a mention: `fetch` in a file
       * that calls it is not a box here). A name read out of macro soup has no
       * shape anybody parsed, and stays skipped too.
       */
      const declaredHere = (node: RecoveredNode): boolean => {
        if (node.state !== "external") return false;
        const ref = node.ref?.trim();
        if (!ref) return false;
        const { path: codePath, symbol: written, owner } = parseRef(ref);
        if (!written) return false;
        const parsed = parseSymbol(written);
        if ("garbled" in parsed || routeOf(parsed.symbol)) return false;
        const language = languageOf(codePath);
        if (!language) return false;
        const absolute = workspace.resolve(codePath);
        if (!absolute || workspace.stat(absolute) !== "file") return false;
        const source = workspace.read(absolute);
        if (source === undefined) return false;
        if (owner && !ownerIsHere(owner, absolute, source)) return false;
        const declared = declaredShapes(source, language)?.get(spelledHere(source, parsed.symbol, language)) ?? [];
        return declared.length > 0 && declared.every(({ soup }) => !soup);
      };
      /** A whole file here (#435): read as code like any other file ref. */
      const fileHere = (node: RecoveredNode): boolean => {
        if (node.state !== "external") return false;
        const ref = node.ref?.trim();
        if (!ref) return false;
        const { path: filePath, symbol } = parseRef(ref);
        if (symbol || filePath.includes("*")) return false;
        const absolute = workspace.resolve(filePath);
        return !!absolute && workspace.stat(absolute) === "file";
      };
      /*
       * A door is anchored on purpose (#272): the box stands for the outside
       * thing and its ref for the routine that reaches it. That is read as code
       * and is not a wrong mark, so it carries no sentence.
       */
      const atADoor = (node: RecoveredNode): boolean => {
        const { path: doorPath, symbol } = parseRef(node.ref!.trim());
        const language = languageOf(doorPath);
        const absolute = workspace.resolve(doorPath);
        if (!symbol || !language || !absolute) return false;
        const source = workspace.read(absolute);
        if (source === undefined) return false;
        const reading = outsideCallsIn(source, language);
        return reading.read && reading.calls.some((call) =>
          call.routine === spelledHere(source, symbol, language) && call.reading.verdict === "outside");
      };
      const files = [fromNode, toNode].filter(fileHere);
      const code = [...[fromNode, toNode].filter(declaredHere), ...files];
      const misfiled = code.filter((node) => !atADoor(node));
      if (misfiled.length > 0) {
        markedWrongly.set(`${edge.from} -> ${edge.to}`, misfiled.map((node) =>
          ` ${node.label || node.id} is marked external, but ${node.ref!.trim()} is `
          + `${files.includes(node) ? "a file" : "declared"} in this repository, so the arrow was `
          + "checked as code; drop the external state.").join(""));
      }
      const outsideEnd = (node: RecoveredNode) => node.state === "external" && !code.includes(node);
      if (outsideEnd(fromNode) || outsideEnd(toNode)) {
        /*
         * An unanchored arrow to an external box is unread. But if both ends
         * exist and one is code, the arrow could be made checkable by anchoring
         * the external box at the code that reaches it.
         *
         * The node graph tracks "planned", "built" (code in this repo), and
         * "external". The code end must be "built" -- planned sketches are not
         * there yet, and external boxes by definition are not in this repo.
         * An arrow from code to an external thing is checkable; an arrow from a
         * person to an external thing is not, so the other end must be "built".
         */
        const codeEnd = outsideEnd(fromNode) ? toNode : fromNode;
        if (codeEnd.state === "built") {
          anchorableEdges += 1;
        }
        skipClaimedEdge("endpoint-external");
        continue;
      }

      const fromRef = fromNode.ref?.trim();
      const toRef = toNode.ref?.trim();
      if (!fromRef || !toRef) {
        skipClaimedEdge("endpoint-has-no-ref");
        continue;
      }

      // Parse refs and check what each end actually anchors to
      const { path: fromPath } = parseRef(fromRef);
      const { path: toPath } = parseRef(toRef);

      /*
       * A glob anchors to the directory it lists.
       *
       * `boardCoverage` makes the same conversion for the box check -- a glob
       * names a directory's worth of files, so its directory is what has to be
       * looked at -- and that is why a glob-anchored *box* has never reported
       * drift while every *arrow* touching one did. This path handed `stat` a
       * path with a `*` in it, got "missing" back, and reported the end's file
       * as deleted. The board was fine and the code was fine.
       *
       * The anchor is where the *looking* happens and not what the box claims.
       * `*.ts` claims the files it matches, so the directory is a stepping
       * stone to them and never a stand-in for them -- see `edgeEndpoint`,
       * which is where that distinction is spent.
       *
       * A `*` the glob reader refuses -- one outside the last path segment --
       * anchors to nothing at all. The box already says so loudly, as an
       * `unresolvable-ref` finding; here it is enough that the end is a
       * pattern rather than a file, which is what the skip reason says.
       */
      const fromGlob = globOf(fromPath);
      const toGlob = globOf(toPath);
      const fromPattern = fromPath.includes("*");
      const toPattern = toPath.includes("*");
      const fromAnchor = fromGlob ? fromGlob.directory : fromPath;
      const toAnchor = toGlob ? toGlob.directory : toPath;
      const fromFile = workspace.resolve(fromAnchor);
      const toFile = workspace.resolve(toAnchor);

      // Skip if either anchor is outside the repo
      if (!fromFile || !toFile) {
        skipClaimedEdge("endpoint-outside-repo");
        continue;
      }

      // An end in build output has no source to read, and the box check has
      // already reported it. Saying so by name keeps it out of
      // `unlicensed-language`, where a fingerprint file reads as a hole in the
      // engine rather than a misaimed ref.
      if (generatedRef(fromAnchor, workspace) || generatedRef(toAnchor, workspace)) {
        skipClaimedEdge("endpoint-generated");
        continue;
      }
      const fromStat = workspace.stat(fromFile);
      const toStat = workspace.stat(toFile);
      /*
       * A pattern is a set of files however its directory stats, so it never
       * reaches the two-file channels below. Letting one through would hand a
       * path with a `*` in it to a reader that resolves imports.
       */
      const fromSingle = !fromPattern && fromStat === "file";
      const toSingle = !toPattern && toStat === "file";
      if (!fromSingle || !toSingle) {
        /*
         * Three things land here and they are not the same to a reader: an end
         * standing for a subsystem is a choice, an end standing for a set of
         * files is a choice, and an end pointing at a file that is gone is
         * already reported as drift by the node check.
         *
         * Only a real path can be the third one. A well-formed glob anchors to
         * a directory, so a directory that is gone is missing in the ordinary
         * way and the box says so too. A `*` the glob reader refused anchors to
         * nothing, and `stat` answering "missing" about a path with a `*` in it
         * is not news about the repository -- reading it as news is the whole
         * of this bug.
         *
         * A pattern on either end names the arrow, even when the other end is a
         * plain directory: it is the more specific of the two shapes and the
         * more surprising thing to find on a board.
         */
        const missing = (!fromPattern || Boolean(fromGlob)) && fromStat === "missing"
          || (!toPattern || Boolean(toGlob)) && toStat === "missing";
        const shape: EdgeSkipReason = fromPattern || toPattern ? "glob-ref" : "directory-ref";
        /*
         * A box standing for a directory means everything under it, and the
         * code graph can answer that: does anything in here reach the other
         * end? Confirmed is checked; not confirmed stays a skip, because the
         * graph proving nothing proves nothing.
         *
         * A glob means the files it matches, so it is expanded to them rather
         * than answered for by its directory. A pattern the lister cannot
         * expand has no evidence and so gets no confirmation -- the skip below,
         * which is the same answer it had before the graph was consulted.
         */
        const fromEvidence = fromPattern
          ? edgeEndpoint(fromPath, fromFile, workspace)
          : wholeRef(fromAnchor);
        const toEvidence = toPattern
          ? edgeEndpoint(toPath, toFile, workspace)
          : wholeRef(toAnchor);
        if (
          !missing && fromEvidence && toEvidence
          /*
           * Never for a claimed arrow (#304).
           *
           * The comment this replaces said the thing and then did the
           * opposite: "the claim still got no verdict and still has to be
           * counted as one that got none" -- and then confirmed the arrow, so
           * a claim nothing verified was counted as withheld *and* rendered
           * green. The graph answers whether anything under this directory
           * reaches the other end, which is not what `@needs` or `@calls`
           * says, so a claimed arrow goes back to being the skip it was before
           * this channel existed. A plan keeps the promotion: `claimed` is
           * false on a `planned` arrow.
           */
          && !claimed
          && codeGraphConfirms(options?.codeGraph, fromEvidence, toEvidence)
        ) {
          edgesChecked += 1;
          recordEdge(edge, fromNode, toNode, { kind: "confirmed" });
          continue;
        }
        skipClaimedEdge(missing ? "endpoint-file-missing" : shape);
        continue;
      }

      /*
       * A red needs both ends found (#382). Both files are here, and an end's
       * box names something its file does not have -- the box check already
       * says which. Asked after the file-level gates so a gone file, a
       * directory or a glob keeps the reason it always had.
       */
      if (unfoundEnds.has(fromNode.id) || unfoundEnds.has(toNode.id)) {
        // Counted under the arrow's own word, so a `holds` that could not be
        // asked reads as a withheld `holds`, not as nothing.
        if (claimed && edge.claim) {
          const tally = withheldTallyOf(claims, edge.claim);
          tally["endpoint-not-found"] = (tally["endpoint-not-found"] ?? 0) + 1;
          skipEdge("endpoint-not-found", edge, fromNode, toNode);
        } else {
          skipClaimedEdge("endpoint-not-found");
        }
        continue;
      }

      /*
       * The one question with an answer that can be "wrong".
       *
       * Every other check here confirms. `needs` is the exception: the tail
       * declares a dependency on the head, which is a direction, so finding the
       * dependency *only* the other way is proof rather than a hint. That makes
       * this the first thing on a board that can fail a build on an arrow, and
       * the reason `needs.ts` is written almost entirely out of reasons to say
       * nothing.
       *
       * Four gates, all required, and three of them are already above: the arrow
       * carried the claim, its state is `built`, and `checkNeeds` refuses to
       * accuse unless both files are in a measured language, both vouched for by
       * a source index, both parsed to the end, and neither reaches out at
       * runtime. The last two guard the accusation only: since #308, an import
       * written plainly in the tail is confirmed whatever else its file does.
       *
       * Every verdict is acted on here now (#304). It used to be only
       * `backwards`: a confirmed `needs` fell through and was confirmed again
       * by the ordinary channels a moment later, and an absent one went to
       * them too. That reads as harmless and was not -- those channels confirm
       * on an import *either* way and on a third file importing both ends, so
       * they would have given the same green to the arrow drawn backwards.
       * `confirmed` now ends here on the import this reader found, and
       * anything else ends at the gate below.
       */

      /*
       * Why this claim's own reader did not answer, kept for the arrow to say
       * (#304). Set by whichever reader withheld, and read only at the gate
       * below, which is the one place that knows every reader has had its turn.
       *
       * A plan sets nothing: `claimed` is false on a `planned` arrow, which
       * asks its one question and then takes the ordinary channels as before.
       */
      let unansweredWhy: string | undefined;
      const unanswered = (why: string) => { if (claimed) unansweredWhy ??= why; };

      if ((edge.claim === "needs" || edge.claim === "depends") && (claimed || edge.state === "planned")) {
        /*
         * One reader, two words (#323). `@needs` means the import written in
         * the tail; `@depends` means the dependency however many files it runs
         * through. So the verdicts below are the same and what counts as wrong
         * is not: a chain confirms `@depends` and is the accusation against
         * `@needs`, where a language has earned it.
         */
        const strict = edge.claim === "needs";
        const word = edge.claim;
        /*
         * What the far end names, for an import that reaches it only through
         * re-exports (#450): the name the tail would have written if it is
         * that end it imports.
         */
        const wanted = [...new Set([toNode.ref, ...(toNode.refs ?? [])].flatMap((anchor) => {
          const parsed = anchor ? parseRef(anchor) : undefined;
          if (!parsed?.symbol || parsed.path !== toPath) return [];
          return [parsed.symbol.replace(/@.*$/, ""), ...(parsed.owner ? [parsed.owner] : [])];
        }))];
        const needs = checkNeeds(fromPath, toPath, workspace, importCache.configs, options?.ledger, undefined, wanted);
        /*
         * What an import red rests on (#393): an absence the text read off
         * every import it could place, and none it could not. The question is
         * the same walk again with the compiler placing those -- a sibling
         * package by name (#390), a Rust macro path (#383).
         */
        const needsRests = (unplaced: boolean): RedRests => ({
          written: !unplaced,
          unwritten: "an import the text cannot place (a package imported by its name, or a macro reached by a path)",
          ask: (referee) => {
            const where = referee.importTargetAt?.bind(referee);
            if (!where) return { does: undefined };
            /* The first import the compiler could not place, to name in the reason (#416). */
            let unanswered: string | undefined;
            const again = checkNeeds(fromPath, toPath, workspace, importCache.configs, options?.ledger, (file, at) => {
              const answer = where(file, at);
              if (answer === undefined && unanswered === undefined) {
                const absolute = workspace.resolve(file);
                const written = absolute ? workspace.read(absolute).slice(at.start, at.end).replace(/^['"`]|['"`]$/g, "") : "";
                unanswered = `\`${written}\` in ${file}`;
              }
              return answer === undefined || answer === "outside" ? answer : answer.file;
            }, wanted);
            const noAnswer = unanswered === undefined ? undefined : `the compiler gave no answer about where ${unanswered} leads`;
            if (again.verdict === "confirmed") {
              return { does: true, said: `${fromPath} imports ${toPath}: \`${again.evidence.specifier}\` lands there` };
            }
            if (again.verdict === "indirect") {
              const said = `${fromPath} reaches ${toPath} through ${again.via.join(" -> ") || again.evidence.on}`;
              return strict && again.unplaced ? { does: undefined, said: noAnswer ?? said } : { does: !strict, said };
            }
            if (again.verdict === "refuted" || again.verdict === "backwards") {
              return again.unplaced
                ? { does: undefined, ...(noAnswer ? { said: noAnswer } : {}) }
                : { does: false, said: `none of ${fromPath}'s imports lands on ${toPath}` };
            }
            if (again.verdict === "withheld") return { does: undefined, said: `with the compiler's answers the imports could not be read: ${again.why}` };
            return {
              does: undefined,
              said: noAnswer ?? `with every import placed, the walk through them passed a file that cannot be read to the end `
                + `(code loaded at run time, or a parse that broke), so whether ${fromPath} gets to ${toPath} through other files `
                + "cannot be said",
            };
          },
        });
        /*
         * A `planned` arrow asks this one question and ignores every other
         * answer it could get (#124).
         *
         * The gate below it -- the arrow is `built` -- was protecting the right
         * thing and reaching too far. What it protects is the *accusation*:
         * sketching a dependency that currently runs the other way is a thing
         * people do on purpose, and a red finding about it would be a lie about
         * a plan. That still holds and nothing here changes it.
         *
         * What it was also doing, unintentionally, was leaving the promotion
         * unguarded. Promotion asks whether the two ends are connected, and
         * "connected" has no direction: a dependency built the opposite way to
         * the plan satisfies it exactly as well as the planned one does. So the
         * arrow was corroborated, promoted, and reported as good news -- and the
         * direction only read on the run *after*, once the arrow was `built`,
         * which then contradicted it. Two runs, opposite answers, nothing
         * changed in between, and the first of the two is the one people act on.
         *
         * So the question is asked here instead, before the promotion is
         * offered rather than a run after it was taken. Only `backwards` is
         * acted on. Everything else -- confirmed, withheld -- falls through to
         * the ordinary channels untouched, which is what keeps this from being a
         * second checker with its own opinions about plans.
         *
         * The claim tallies are deliberately not touched. They answer "are the
         * live claims on this board being held to anything", and a plan makes no
         * claim about today; its direction is read for one question only, and
         * the answer to that question is the work item below rather than a
         * number in a summary.
         *
         * `plannedWithheld` is not touched either, and for the opposite reason:
         * it exists for the plan whose ends nothing could read, and this arrow's
         * ends were read. Getting here at all means the question was asked.
         */
        if (edge.state === "planned") {
          if (needs.verdict === "backwards") {
            // Counted for the same reason the `built` exit below counts itself:
            // this path does not reach the channels underneath, and a report
            // that names an arrow while claiming to have checked none of them
            // invites the reader to distrust it.
            edgesChecked += 1;
            const { evidence } = needs;
            recordEdge(edge, fromNode, toNode, { kind: "finding", finding: {
              from: fromPath,
              to: toPath,
              fromLabel: fromNode.label,
              toLabel: toNode.label,
              fromRef,
              toRef,
              kind: "built-backwards",
              detail:
                `the plan says ${fromNode.label || fromPath} needs `
                + `${toNode.label || toPath}, and what is there runs the other way — `
                + `${evidence.file} line ${evidence.line} declares "${evidence.specifier}", `
                + `and ${fromPath} declares nothing on ${toPath}. Left planned rather `
                + `than marked built: either the arrow is drawn the wrong way round, `
                + `or the code is. If the code is right, `
                + `\`drift --accept "${edge.from} -> ${edge.to}"\` turns the arrow round `
                + `and the next check marks it built.`,
            }, rests: WRITTEN /* advisory: never a red */ });
            continue;
          }
        } else if (needs.verdict === "withheld") {
          const withheld = strict ? claims.needsWithheld : claims.dependsWithheld;
          withheld[needs.why] = (withheld[needs.why] ?? 0) + 1;
          unanswered(needs.why);
        } else {
          if (strict) claims.needsChecked += 1;
          else claims.dependsChecked += 1;
          if (needs.verdict === "backwards") {
            /*
             * Counted as checked here rather than by falling through, because
             * this exit is the only one that does not reach the channels below.
             * Leaving it out read as "1 arrow drawn backwards · 0 arrows
             * checked", which invites the reader to distrust the finding.
             */
            edgesChecked += 1;
            const { evidence } = needs;
            /*
             * A claim written this turn gets its own sentence.
             *
             * The next turn's check is the first one that sees a `needs` an agent
             * wrote a moment ago, and a bare "this is wrong" then reads as the
             * tool accusing somebody of something the tool itself wrote. The
             * baseline is only present when the board is modified and
             * uncommitted, which is exactly the window where that is the case.
             */
            const wasClaimed = baselineGraph?.edges.some(
              (was) => was.from === edge.from && was.to === edge.to && was.claim === "needs",
            );
            const fresh = baselineGraph !== undefined && !wasClaimed;
            recordEdge(edge, fromNode, toNode, { kind: "finding", finding: {
              from: fromPath,
              to: toPath,
              fromLabel: fromNode.label,
              toLabel: toNode.label,
              fromRef,
              toRef,
              kind: "backwards-edge",
              detail:
                (fresh ? "a claim written this turn is already wrong: " : "")
                + `this arrow says ${fromNode.label || fromPath} needs `
                + `${toNode.label || toPath}, but the dependency runs the other way — `
                + `${evidence.file} line ${evidence.line} declares "${evidence.specifier}", `
                + `and ${fromPath} declares nothing on ${toPath}. Turn the arrow round`
                /*
                 * The way out, said where the accusation is (#141).
                 *
                 * This is the only finding here that means *wrong*, and until
                 * there was a command for it the only answers were to change
                 * the code or hand-edit the board file -- so the loudest thing
                 * this tool says was the one thing nobody could act on. An
                 * affordance nobody can see from the finding is not one.
                 *
                 * Second, and phrased as the exception, because it is: the
                 * common case is that the code drifted and the diagram was
                 * right, and a report that led with "or just accept it" would
                 * be teaching people to silence the check.
                 */
                + ` — or, if the code is right and the arrow was wrong, `
                + `\`drift --accept "${edge.from} -> ${edge.to}"\` turns it round for you.`,
            }, rests: needsRests(needs.unplaced) });
            continue;
          }
          if (needs.verdict === "confirmed") {
            /*
             * Confirmed here, on the import this reader found, rather than by
             * falling through (#304).
             *
             * Falling through worked and rested on the wrong evidence: the
             * channels below confirm on an import *either* way and on a third
             * file importing both ends, and `@needs` means a direct import
             * from this end to that one. A true claim was getting its green
             * from a check that would have given the same green to the arrow
             * drawn backwards -- and did, 43 times on `bench:planted`.
             */
            edgesChecked += 1;
            recordEdge(edge, fromNode, toNode, { kind: "confirmed" });
            continue;
          }
          if (needs.verdict === "indirect") {
            /*
             * No import, and a chain of them (#323).
             *
             * `@depends` is claiming exactly that, so it confirms. `@needs`
             * means the import written here, so the chain is what makes the
             * arrow wrong -- in a language whose measurement says no true
             * import hides behind one, which is Rust and TypeScript and not
             * Python. Where it does not, the route is reported and the arrow
             * is left standing, the reading `calls-one-level-up` gives.
             */
            edgesChecked += 1;
            const route = [fromPath, ...needs.via, toPath];
            // A `via` naming these files is the summary on purpose (#375):
            // the chain is what the arrow says, as it is for `@depends`.
            if (!strict || viaNamesRoute(edge.via, route)) {
              recordEdge(edge, fromNode, toNode, { kind: "confirmed" });
              continue;
            }
            const hops = needs.via.length + 1;
            const through = `it gets there in ${hops} steps, through ${needs.via.join(" -> ")}`;
            /*
             * Where the language may accuse, the hops are the red (2026-11-08:
             * a plain arrow means direct), with the literal edit for each way
             * out. Where it may not -- a Python tail that writes a name the
             * head defines, which may reach it through a re-export -- the
             * route is a note, and it says which name kept it one.
             */
            const held = needs.named
              ? ` ${fromPath} writes \`${needs.named}\`, ${wanted.length > 0 ? "the name this arrow points at" : `which ${toPath} defines`}, and gets it from ${toPath} `
                + `through ${needs.via.join(" -> ")}: a needs arrow means an import that names ${toPath} itself, `
                + `but that is not called wrong.`
              : needs.handedOn === "*"
                ? ` ${fromPath} has a star import, which may hand on what ${toPath} defines, so this is not called wrong.`
                : needs.handedOn && needs.handedOn !== "?"
                  ? ` ${fromPath} writes \`${needs.handedOn}\`, which ${toPath} defines and a re-export `
                    + `may hand on, so this is not called wrong.`
                  : "";
            /*
             * A package Python runs on the way to a module the tail names
             * (#450): the line names the module, not the package, and the
             * file never uses the package. Not called wrong: pyright lists it.
             */
            if (needs.loaded) {
              recordEdge(edge, fromNode, toNode, { kind: "finding", finding: {
                from: fromPath,
                to: toPath,
                fromLabel: fromNode.label,
                toLabel: toNode.label,
                fromRef,
                toRef,
                kind: "needs-one-level-up",
                detail: `this arrow says ${oneLine(fromNode.label) || fromPath} needs `
                  + `${oneLine(toNode.label) || toPath}, and ${fromPath} line ${needs.evidence.line} imports a module `
                  + `inside that package (\`${needs.evidence.specifier}\` is on the way), which makes Python run `
                  + `${toPath} but does not name it, and nothing else in ${fromPath} uses it. Not called wrong. `
                  + `Point the arrow at the module ${fromPath} imports, or leave it and read it as "depends on".`,
                route,
              }, rests: needsRests(needs.unplaced) });
              continue;
            }
            recordEdge(edge, fromNode, toNode, { kind: "finding", finding: {
              from: fromPath,
              to: toPath,
              fromLabel: fromNode.label,
              toLabel: toNode.label,
              fromRef,
              toRef,
              kind: needs.mayAccuse ? "needs-indirect" : "needs-one-level-up",
              detail: needs.mayAccuse
                ? notDirectSentence("needs", route, `${edge.from} -> ${edge.to}`)
                : `this arrow says ${oneLine(fromNode.label) || fromPath} needs `
                  + `${oneLine(toNode.label) || toPath}, and ${fromPath} does not import it -- `
                  + `${through}.${held} Draw the hop, or leave the arrow where it is and read it as "depends on".`,
              route,
            }, rests: needsRests(needs.unplaced) });
            continue;
          }
          if (needs.verdict === "refuted") {
            /*
             * No import, and nothing it imports leads there either (#323).
             * The one `needs` red that rests on an absence, licensed on its
             * own axis per language, and reached only after the walk came
             * back empty through files that could all be read.
             */
            edgesChecked += 1;
            const wasClaimed = baselineGraph?.edges.some(
              (was) => was.from === edge.from && was.to === edge.to && was.claim === word,
            );
            const fresh = baselineGraph !== undefined && !wasClaimed;
            recordEdge(edge, fromNode, toNode, { kind: "finding", finding: {
              from: fromPath,
              to: toPath,
              fromLabel: fromNode.label,
              toLabel: toNode.label,
              fromRef,
              toRef,
              kind: "needs-absent",
              detail:
                (fresh ? "a claim written this turn is already wrong: " : "")
                + `this arrow says ${oneLine(fromNode.label) || fromPath} ${word} `
                + `${oneLine(toNode.label) || toPath}, and ${fromPath} does not import `
                + `${toPath}, directly or through anything it imports. Point the arrow `
                + `at what ${fromPath} does import, or drop it.`,
            }, rests: needsRests(needs.unplaced) });
            continue;
          }
          /*
           * `absent`: neither file declares the other, and the accusation was
           * not available -- a file on the way could not be read to the end,
           * or this language has no licence to accuse from an absence. The
           * arrow is not verified, with that as the reason.
           */
          unanswered("no import either way");
        }
      }

      /*
       * When both ends name symbols, ask the sharper question.
       *
       * The anchors already say what a box is: a bare path is a file, a
       * `path#symbol` is a function, a `refs` list is a feature. So the check
       * takes its granularity from the claim that was written rather than from
       * a field somebody has to keep in sync -- both ends symbol-anchored in a
       * language with a table gets function granularity, anything less falls
       * through to the file-level channels below.
       *
       * This runs before the TypeScript gate on purpose: the case it was built
       * for is Rust.
       */
      const fromEnd = { file: fromFile, path: fromPath, symbols: symbolsOf(fromNode, fromFile, workspace) };
      const toEnd = { file: toFile, path: toPath, symbols: symbolsOf(toNode, toFile, workspace) };
      const bothNamed = fromEnd.symbols.length > 0 && toEnd.symbols.length > 0;
      /*
       * Asked by `recordEdge` only if this claim's own red is withdrawn
       * (#463), and only about the end its reader did not read. From the text
       * alone: no compiler's answer about a value is taken here.
       */
      const askedEnd = edge.claim ? KIND_BEHIND_A_WITHDRAWN_RED[edge.claim] : undefined;
      if (claimed && edge.claim && bothNamed && askedEnd) {
        const claim = edge.claim;
        const end = (side: "from" | "to") => side === askedEnd
          ? { source: workspace.read(side === "from" ? fromFile : toFile),
            language: languageOf(side === "from" ? fromFile : toFile),
            symbols: (side === "from" ? fromEnd : toEnd).symbols }
          : { source: "", language: undefined, symbols: [] };
        kindAfterWithdrawal = () => lackingEnd(claim, end("from"), end("to"));
      }

      /*
       * What this claim's own reader is about to count as "not sure", and what
       * it is about to call unreadable, kept so an end of the wrong kind can
       * take both back when it turns the arrow red below (#297). One arrow is
       * one answer, and a red that was also tallied as a refusal would be two.
       */
      const tallyOf = edge.claim ? withheldTallyOf(claims, edge.claim) : undefined;
      const tallyBefore = tallyOf ? { ...tallyOf } : undefined;
      const garbledBefore = garbledClaims.length;
      /*
       * A `calls-refuted` resting on calls that landed in the far file beside
       * the head (#430), held until the end's own kind is asked: "the far end
       * is a value, point the arrow at the routine" says what to fix, where
       * "never calls it" only says that something is wrong.
       */
      let besideTheHead: (() => void) | undefined;

      /*
       * `@takes` / `@returns`: does the head's signature name the tail's type?
       *
       * Placed with `needs` rather than with `feeds`, because it belongs to the
       * same family: it can say **wrong**. The tail is a type and the head is a
       * function, so the arrow reads head-inward -- `Request -> user_handler`,
       * which is the direction an agent draws dataflow -- and the question is
       * asked of the head's declaration.
       *
       * Three answers and they are three different kinds of thing. Naming the
       * type in the claimed half confirms the arrow. Naming it in the other half
       * is `signature-other-half`, counted and named and never a finding: the
       * relationship is real and the position is wrong, which is a thing to look
       * at rather than a thing to fail a build over. Not naming it anywhere, in
       * a signature every name of which means itself, is the finding -- and
       * `signature.ts` withholds on every signature where that last clause stops
       * being true.
       *
       * A `planned` arrow is refused the accusation and keeps the confirmation,
       * the same way `needs` is: sketching a signature that does not exist yet is
       * the entire point of a plan, and a red finding about it would be a lie
       * about one.
       */
      const signatureClaim = edge.claim === "takes" || edge.claim === "returns"
        ? edge.claim
        : undefined;
      if (signatureClaim && (claimed || edge.state === "planned")) {
        const position = signatureClaim === "takes" ? "parameter" as const : "return" as const;
        const language = languageOf(toFile);
        const noteWithheld = (why: SignatureWithheld | "misplaced" | EdgeSkipReason) => {
          if (claimed) claims.signatureWithheld[why] = (claims.signatureWithheld[why] ?? 0) + 1;
          unanswered(why);
        };

        if (toEnd.symbols.length === 0 || fromEnd.symbols.length === 0) {
          // One end anchors a file rather than a name, so there is no signature
          // to read or no type name to look for. The node check already says
          // what a bare path is; this only declines to guess.
          noteWithheld("endpoint-has-no-ref");
        } else if (!language) {
          noteWithheld("unreadable");
        } else {
          /*
           * The tail's own source is passed so an alias declared beside the
           * type can be seen (#303). `use crate::model::{Req, Request}` marks
           * neither name as a rename, and only the file declaring Request says
           * that `Req` is another spelling of it -- so a signature naming `Req`
           * read without that file is an absence built on not having looked.
           */
          const fromLanguage = languageOf(fromFile);
          const subject = fromLanguage ? { source: workspace.read(fromFile), language: fromLanguage } : undefined;
          let verdict = signatureNames(
            workspace.read(toFile), toEnd.symbols[0]!, fromEnd.symbols, position, language, subject,
          );
          /*
           * A head written `Type::method` is that type's method when this
           * confirms (`owner.ts`): asked again over a view of the file in
           * which no other `method` can answer. The plain reading stands for
           * everything else, so this only ever turns a green to "not sure".
           */
          const toOwner = ownerOf(toNode, toPath);
          if (verdict.verdict === "confirmed" && toOwner) {
            const view = ownerView(workspace.read(toFile), language, toEnd.symbols[0]!, toOwner);
            if (view !== undefined
              && signatureNames(view, toEnd.symbols[0]!, fromEnd.symbols, position, language, subject).verdict !== "confirmed") {
              verdict = { verdict: "withheld", why: "other-owner" };
            }
          }

          if (verdict.verdict === "confirmed") {
            if (claimed) claims.signatureConfirmed += 1;
            edgesChecked += 1;
            recordEdge(edge, fromNode, toNode, { kind: "confirmed" });
            continue;
          }
          if (verdict.verdict === "misplaced") {
            noteWithheld("misplaced");
            edgesChecked += 1;
            const { evidence } = verdict;
            const claimedHalf = position === "parameter" ? "takes" : "returns";
            const otherHalf = position === "parameter" ? "returns" : "takes";
            recordEdge(edge, fromNode, toNode, {
              kind: "unconfirmed",
              reason: "signature-other-half",
              detail:
                `this arrow says ${oneLine(toNode.label) || toPath} ${claimedHalf} `
                + `${oneLine(fromNode.label) || fromPath}, and the signature names it on the other side: `
                + `${toPath} line ${evidence.line} is \`${evidence.signature}\`. `
                + `Either the arrow wants @${otherHalf}, or it is drawn the wrong way round.`,
            });
            continue;
          }
          if (verdict.verdict === "withheld") {
            noteWithheld(verdict.why);
          } else if (edge.state === "planned") {
            /*
             * A plan whose signature has not been written yet. Counted so the
             * report can say the question was asked, and then left alone: the
             * ordinary channels below decide whether the arrow promotes.
             */
            noteWithheld("no-function-body");
          } else {
            edgesChecked += 1;
            const claimedHalf = position === "parameter" ? "parameters" : "return type";
            /*
             * A claim written this turn gets its own opening, for the reason the
             * `needs` accusation does: the first check to see it runs moments
             * after an agent wrote it, and a bare "this is wrong" then reads as
             * the tool accusing somebody of something it wrote itself.
             */
            const wasClaimed = baselineGraph?.edges.some(
              (was) => was.from === edge.from && was.to === edge.to
                && was.claim === signatureClaim,
            );
            const fresh = baselineGraph !== undefined && !wasClaimed;
            const signatureSites = throughAliases(toAnchor, verdict.sites, workspace, importCache.configs);
            recordEdge(edge, fromNode, toNode, { kind: "finding", finding: {
              from: fromPath,
              to: toPath,
              fromLabel: fromNode.label,
              toLabel: toNode.label,
              fromRef,
              toRef,
              kind: "signature-absent",
              detail:
                (fresh ? "a claim written this turn is already wrong: " : "")
                + `this arrow says the ${claimedHalf} of ${oneLine(toNode.label) || toPath} `
                + `${signatureClaim === "takes" ? "take" : "return"} `
                + `${oneLine(fromNode.label) || fromPath}, and ${toPath} line ${verdict.line} declares `
                + `\`${verdict.signature}\`, which does not name it. `
                + `Either the arrow points at the wrong function, or the signature changed.`,
            }, rests: {
              written: unwrittenNames(signatureSites).length === 0,
              unwritten: `${position === "parameter" ? "parameters" : "a return type"} not written out, or written `
                + `through an alias (${unwrittenNames(signatureSites).map((name) => `\`${name}\``).join(", ")})`,
              ask: (referee) => askTypeParts(
                referee,
                signatureSites.map((one) => ({ file: toPath, name: one.name, at: one, written: one.written })),
                declaredIn(workspace.read(fromFile), fromLanguage ?? language, fromPath, fromEnd.symbols[0]!),
                "is",
                language === "python" ? aliasesIn(toAnchor, workspace, importCache.configs) : undefined,
                aliasParts(workspace.read(fromFile), fromLanguage ?? language, fromEnd.symbols),
              ),
            } });
            continue;
          }
        }
      }

      /*
       * `@holds`: is one of the tail's fields of the head's type?
       *
       * Read at the **from** end, which is the one place in this file a claim is
       * answered by the tail's declaration rather than the head's. That is the
       * direction decision recorded in `holds.ts` -- the author of the only
       * hand-drawn claim in this project's corpus drew containment holder-first,
       * and UML has pointed whole to part for thirty years. Getting it wrong
       * here would make every field arrow on every board read backwards.
       *
       * A `planned` arrow is refused the accusation and keeps the confirmation,
       * exactly as `needs` and the signature words are: sketching a type whose
       * fields do not exist yet is what a plan is for, and a red about one would
       * be a lie about a plan.
       */
      if (edge.claim === "holds" && (claimed || edge.state === "planned")) {
        const language = languageOf(fromFile);
        const noteHeld = (why: HoldsWithheld | EdgeSkipReason) => {
          if (claimed) claims.holdsWithheld[why] = (claims.holdsWithheld[why] ?? 0) + 1;
          unanswered(why);
        };

        if (fromEnd.symbols.length === 0 || toEnd.symbols.length === 0) {
          // One end names a file rather than a type, so there is no field list
          // to read or no name to look for.
          noteHeld("endpoint-has-no-ref");
        } else if (!language) {
          noteHeld("unreadable");
        } else {
          /*
           * The far end's source is passed so the sort of the thing being
           * claimed can be checked. A field list can never name a function, so
           * an arrow drawn from a type to a routine is a category error and
           * gets silence rather than a red -- see `not-a-type` in `holds.ts`.
           */
          const toLanguage = languageOf(toFile);
          const verdict = heldTypes(
            workspace.read(fromFile), fromEnd.symbols[0]!, toEnd.symbols, language,
            toLanguage ? { source: workspace.read(toFile), language: toLanguage } : undefined,
          );

          /*
           * A field nobody typed -- `self.url = URL(url)` -- holds whatever the
           * compiler says it does (#397). Only a field with no annotation at
           * all: `seat: S` is written, and what `S` stands for is #380's,
           * which the gate asks without confirming. The compiler's yes
           * confirms; anything else leaves the absence to the gate below,
           * which never lets it stand on an unwritten field.
           */
          const untyped = verdict.verdict === "absent"
            ? verdict.sites.filter((one) => !one.annotation && !one.property && verdict.unwritten.includes(one.name))
            : [];
          if (untyped.length > 0 && untypedFieldHolds(
            options?.closedBodyReferee, fromPath, untyped,
            { file: toPath, names: toEnd.symbols, ...declaredIn(workspace.read(toFile), toLanguage ?? language, toPath, toEnd.symbols[0]!) },
            workspace, importCache.configs,
          )) {
            if (claimed) claims.holdsConfirmed += 1;
            edgesChecked += 1;
            recordEdge(edge, fromNode, toNode, { kind: "confirmed" });
            continue;
          }

          if (verdict.verdict === "confirmed") {
            if (claimed) claims.holdsConfirmed += 1;
            edgesChecked += 1;
            recordEdge(edge, fromNode, toNode, { kind: "confirmed" });
            continue;
          }
          if (verdict.verdict === "withheld") {
            noteHeld(verdict.why);
            /*
             * A category error is loud, and this is the one refusal here that
             * is. Every other reason to withhold means "the code might be
             * hiding the answer" -- an alias, a quoted annotation, a macro --
             * and the arrow could go green tomorrow without anybody touching
             * the board. `not-a-type` never can: a field list cannot name a
             * function, so this arrow will be silent forever.
             *
             * That is the definition `garbledClaims` already carries -- "a line
             * on the board that no check can ever read, and leaving it out
             * would let it sit there quietly forever" -- and it is what #190
             * means by catching a category error when the arrow is drawn rather
             * than silently withholding it. The first version of this went
             * quiet, which is precisely the checker-that-was-never-going-to-
             * answer the sorts layer exists to replace.
             *
             * Not a red: a red says the code disagrees, and the code has not
             * been asked anything. The board is wrong, not the code.
             */
            if (verdict.why === "not-a-type" && claimed) {
              garbledClaims.push({
                on: "arrow",
                label: `${oneLine(fromNode.label) || edge.from} → ${oneLine(toNode.label) || edge.to}`,
                written: "holds",
                detail: `@holds says a field of ${oneLine(fromNode.label) || fromPath} is of `
                  + `${oneLine(toNode.label) || toPath}'s type, and `
                  + `${oneLine(toNode.label) || toPath} is a function rather than a type. `
                  + `A field list can never name a function, so nothing can ever read this claim. `
                  + `Point the arrow at the type the field is of, or drop the claim.`,
              });
            }
          } else if (edge.state === "planned") {
            noteHeld("no-function-body");
          } else {
            edgesChecked += 1;
            /*
             * A claim written this turn gets its own opening, for the reason the
             * signature accusation does: the first check to see it runs moments
             * after an agent wrote it, and a bare "this is wrong" then reads as
             * the tool accusing somebody of something it wrote itself.
             */
            const wasClaimed = baselineGraph?.edges.some(
              (was) => was.from === edge.from && was.to === edge.to && was.claim === "holds",
            );
            const fresh = baselineGraph !== undefined && !wasClaimed;
            const holdsSites = throughAliases(fromAnchor, verdict.sites, workspace, importCache.configs);
            // A name typed elsewhere in the class with no alias in it is still written.
            const typedPlainly = new Set(holdsSites.filter((one) => one.written).map((one) => one.name));
            const aliased = unwrittenNames(holdsSites.filter((one) => !typedPlainly.has(one.name) && !verdict.unwritten.includes(one.name)));
            recordEdge(edge, fromNode, toNode, { kind: "finding", finding: {
              from: fromPath,
              to: toPath,
              fromLabel: fromNode.label,
              toLabel: toNode.label,
              fromRef,
              toRef,
              kind: "holds-absent",
              detail:
                (fresh ? "a claim written this turn is already wrong: " : "")
                + `this arrow says a field of ${oneLine(fromNode.label) || fromPath} holds `
                + `${oneLine(toNode.label) || toPath}, and ${fromPath} declares `
                + `\`${verdict.fields}\`, which does not name it. `
                + `Either the arrow points at the wrong type, or the fields changed.`,
            }, rests: {
              written: verdict.unwritten.length === 0 && aliased.length === 0,
              unwritten: `fields whose type is not written, or written through an alias `
                + `(${[...verdict.unwritten, ...aliased].map((name) => `\`${name}\``).join(", ")})`,
              ask: (referee) => askTypeParts(
                referee,
                holdsSites.map((one) => ({ file: fromPath, name: one.name, at: one, written: one.written })),
                declaredIn(workspace.read(toFile), toLanguage ?? language, toPath, toEnd.symbols[0]!),
                "is",
                language === "python" ? aliasesIn(fromAnchor, workspace, importCache.configs) : undefined,
                aliasParts(workspace.read(toFile), toLanguage ?? language, toEnd.symbols),
              ),
            } });
            continue;
          }
        }
      }

      /*
       * `@conforms`: does the tail's declaration say it is one of the head?
       *
       * Read at the **from** end, like `holds`: the tail is the subtype and its
       * own declaration is where the answer is written. `class Handler(Base)`,
       * `class Store extends Cache`, `interface Props extends Base`.
       *
       * The one word here whose footing changes with the language, which is why
       * `conforms.ts` exists as a file rather than as a branch in this one. A
       * base list is a closed region in Python and TypeScript, so an absence
       * refutes. In Rust `impl Trait for Type` is a free-standing item that may
       * sit in any file in the crate, so the reader confirms what it finds and
       * withholds with `region-is-the-crate` -- and the licence grid says `no`
       * for Rust a second time, so a bug here could not turn into a red anyway.
       *
       * The far end's source is passed for two things: the sort of what sits
       * there, so an arrow drawn at a routine is a category error rather than an
       * absence, and whether the far end names *this* end as its base -- which
       * is the arrow drawn backwards, and the case the word is worth having for.
       *
       * A `planned` arrow keeps the confirmation and is refused the accusation,
       * as every other claim here is: sketching a class hierarchy before writing
       * it is what a plan is for, and a red about one would be a lie about a plan.
       */
      if (edge.claim === "conforms" && (claimed || edge.state === "planned")) {
        const language = languageOf(fromFile);
        const noteConforms = (why: ConformsWithheld | EdgeSkipReason) => {
          if (claimed) claims.conformsWithheld[why] = (claims.conformsWithheld[why] ?? 0) + 1;
          unanswered(why);
        };

        if (fromEnd.symbols.length === 0 || toEnd.symbols.length === 0) {
          // One end names a file rather than a type, so there is no base list to
          // read or no name to look for.
          noteConforms("endpoint-has-no-ref");
        } else if (!language) {
          noteConforms("unreadable");
        } else {
          const toLanguage = languageOf(toFile);
          const verdict = conformedTypes(
            workspace.read(fromFile), fromEnd.symbols[0]!, toEnd.symbols, language,
            toLanguage ? { source: workspace.read(toFile), language: toLanguage } : undefined,
          );

          if (verdict.verdict === "confirmed") {
            if (claimed) claims.conformsConfirmed += 1;
            edgesChecked += 1;
            recordEdge(edge, fromNode, toNode, { kind: "confirmed" });
            continue;
          }
          /*
           * Not a base of its own: is it one through its bases' base lists?
           * Reached, no red. Not followed all the way, and "names other
           * things" is no longer read off writing (#393).
           */
          const chain = verdict.verdict === "absent" && verdict.bases && !verdict.reversed
            ? baseChain(fromAnchor, fromEnd.symbols[0]!, toEnd.symbols, workspace, importCache.configs)
            : "closed";
          if (chain === "reaches") {
            noteConforms("through-a-base");
          } else if (verdict.verdict === "withheld") {
            noteConforms(verdict.why);
            /*
             * The two refusals that can never come good, and so the two that are
             * said out loud. Every other reason here means the code might be
             * hiding the answer -- an alias, a mixin, a base in another file --
             * and the arrow could go green tomorrow without anybody touching the
             * board.
             *
             * A routine at either end never can. Nothing is ever one of a
             * function, and a function is never one of anything, so this arrow
             * will be silent forever -- which is the definition `garbledClaims`
             * carries. It is also the claim this word will meet most: a function
             * that satisfies a protocol is structural typing, which is written
             * down nowhere and is not on offer.
             *
             * Not a red: a red says the code disagrees, and the code has not
             * been asked anything. The board is wrong, not the code.
             */
            const sort = verdict.why === "not-a-type"
              ? { end: oneLine(toNode.label) || toPath, fix: "Point the arrow at the type it is one of" }
              : verdict.why === "subject-not-a-type"
                ? { end: oneLine(fromNode.label) || fromPath, fix: "Draw it from the type that has the base" }
                : undefined;
            if (sort && claimed) {
              garbledClaims.push({
                on: "arrow",
                label: `${oneLine(fromNode.label) || edge.from} → ${oneLine(toNode.label) || edge.to}`,
                written: "conforms",
                detail: `@conforms says ${oneLine(fromNode.label) || fromPath} is one of `
                  + `${oneLine(toNode.label) || toPath}, and ${sort.end} is a function rather than `
                  + `a type. A function has no bases and nothing is ever one of a function, so `
                  + `nothing can ever read this claim. ${sort.fix}, or drop the claim.`,
              });
            }
          } else if (edge.state === "planned") {
            noteConforms("no-function-body");
          } else {
            edgesChecked += 1;
            /*
             * A claim written this turn gets its own opening, for the reason
             * every other accusation here does: the first check to see it runs
             * moments after an agent wrote it, and a bare "this is wrong" then
             * reads as the tool accusing somebody of something it wrote itself.
             */
            const wasClaimed = baselineGraph?.edges.some(
              (was) => was.from === edge.from && was.to === edge.to && was.claim === "conforms",
            );
            const fresh = baselineGraph !== undefined && !wasClaimed;
            recordEdge(edge, fromNode, toNode, { kind: "finding", finding: {
              from: fromPath,
              to: toPath,
              fromLabel: fromNode.label,
              toLabel: toNode.label,
              fromRef,
              toRef,
              kind: "conforms-absent",
              detail:
                (fresh ? "a claim written this turn is already wrong: " : "")
                + `this arrow says ${oneLine(fromNode.label) || fromPath} is one of `
                + `${oneLine(toNode.label) || toPath}, and ${fromPath} declares `
                + `${verdict.bases ? `\`${verdict.bases}\`` : "no base at all"}, which does not `
                + "name it. "
                /*
                 * The reverse, when the reader could see it. Without this the row
                 * says "wrong" about the commonest way to get this arrow wrong
                 * and leaves somebody looking for a base that was never missing.
                 */
                + (verdict.reversed
                  ? `${oneLine(toNode.label) || toPath} is one of `
                    + `${oneLine(fromNode.label) || fromPath} instead — the arrow is the right `
                    + "fact drawn backwards, so turn it round."
                  : "Either the arrow points at the wrong type, or the declaration changed."),
            }, rests: {
              written: verdict.written && chain === "closed",
              unwritten: chain === "unfollowed"
                ? "a base whose own declaration could not be followed, which may itself be one of it"
                : `a class that writes no base list, which may still fit \`${oneLine(toNode.label) || toPath}\` without saying so`,
              ask: (referee) => {
                const head = declaredIn(workspace.read(toFile), toLanguage ?? language, toPath, toEnd.symbols[0]!);
                const tail = declaredIn(workspace.read(fromFile), language, fromPath, fromEnd.symbols[0]!);
                // A class fits wherever it is itself wanted, and "is one of
                // itself" is not what the arrow asks: that red rests on its
                // base list alone.
                const itself = head.at.some((one) => tail.at.some((other) => one.file === other.file && one.line === other.line));
                return itself
                  ? { does: undefined, unasked: true }
                  : askFits(referee, verdict.sites.map((one) => ({ file: fromPath, name: one.name, at: one })), head);
              },
            } });
            continue;
          }
        }
      }

      /*
       * The tail's constructions, read the way `@builds` reads them: with
       * Python's imports, TypeScript's followed `new C()`, and Rust's compiled
       * body behind any "creates none" (#362). `@calls` asks it too when the
       * head is a class (#374), since creating one is one way to call it.
       */
      const readConstructions = (
        language: Language, toLanguage: Language | undefined, forCalls = false,
        /** `@calls`' own tail, whose placements a handed-in value is judged by (#432). */
        calls?: CallSide,
        /** The files as read: an owner view of them, for `@calls`' second reading (`owner.ts`). */
        over: Workspace = workspace,
      ) => {
        /*
         * Python's imports, which are the only thing that separates
         * `Response(body)` from `render(body)` (#309). The same `callSide`
         * `@calls` is given, and the **anchors** rather than `fromFile` /
         * `toFile`, for the reason spelled out at the `@calls` block below:
         * the workspace refuses an absolute path, and a `CallSide.file` is
         * compared against the repo-relative file a dependency resolved to.
         *
         * Built for Python and, since #362, TypeScript and Rust: it costs a
         * dependency read per file. TypeScript's grammar has a node that
         * means construction, so it needs the imports for something else --
         * saying "creates none" only once every `new C()` has been followed
         * to a C that is not the head under another name.
         */
        let names: ConstructsNames | undefined;
        /*
         * Whether a class the tail creates is a kind of the head, when its
         * header names some other parent (#362's review). A question nobody
         * answered is counted, so `wouldHelp` starts the compiler for it.
         */
        let ancestryUnanswered = false;
        const ancestors: ConstructsNames["ancestors"] = (file, at) => {
          const answer = options?.closedBodyReferee?.ancestorsAt?.(file, at);
          if (answer === undefined) ancestryUnanswered = true;
          return answer;
        };
        if (language === "python" && edge.state !== "planned") {
          /*
           * Python's absence and backwards go through `@calls`' own call
           * reading (#362), so both sides are built exactly as that block
           * builds them: the second opinion, "go to definition" on the
           * tail, and the overridden methods.
           */
          // `@calls`' borrowed reading asks the stored index too, as `@calls`' own tail does: a class may be kept under another name.
          const tail = callSide(fromAnchor, over, importCache.configs, options?.closedBodyReferee, true, overrides, forCalls ? stored : undefined);
          const head = callSide(toAnchor, over, importCache.configs, options?.closedBodyReferee);
          /*
           * `@builds` read by name (batch 8): where the product keeps a class
           * as a value, and which classes derive from one -- the product's
           * own findings, as `callSide` filters them, unless the tail is a test.
           */
          const byName = tail ? {
            kept: {
              ...tail,
              storedFindings: (name: string, member: boolean, language?: Language) => {
                const found = stored.findings(name, member, language);
                return isTestFile(fromAnchor) ? found : inProduct(found);
              },
            },
            derived: (name: string) => overrides.derivedNames(name),
            reads: (file: string) => stored.reads?.(file) === true,
          } : undefined;
          if (tail) names = { side: tail, target: toAnchor, ancestors, ...(head ? { head } : {}), ...(byName ? { byName } : {}) };
        } else if (language === "python" || language === "ts" || language === "tsx") {
          const tail = callSide(fromAnchor, over, importCache.configs);
          if (tail) names = { side: tail, target: toAnchor, ancestors };
        } else if (language === "rust" && edge.state !== "planned") {
          /*
           * Rust needs rustc's own body for the routine before it may say
           * "creates none" (#362) -- the text cannot say what `x.clone()`
           * makes. `callSide` offers the compiled crate only to a side that
           * asks for it, the way `@calls`' tail does.
           */
          const tail = callSide(fromAnchor, over, importCache.configs, options?.closedBodyReferee, true);
          if (tail) names = { side: tail, target: toAnchor };
        }
        if (names && calls) names = { ...names, calls };
        const verdict = constructions(
          over.read(fromFile), fromEnd.symbols[0]!, toEnd.symbols, language,
          toLanguage && edge.state !== "planned"
            ? {
              source: over.read(toFile),
              routines: routineNamesIn(over.read(toFile), toLanguage),
              language: toLanguage,
              names: fromEnd.symbols,
            }
            : undefined,
          names,
          forCalls,
        );
        return { verdict, ancestryUnanswered };
      };

      /*
       * `@builds`: does the tail make one of the head's type?
       *
       * Read at the **from** end, like `holds`, but for a different reason: the
       * tail is the routine doing the work and the head is what comes out, which
       * is the same direction `returns` runs.
       *
       * The one accusation available is `backwards`, and it is asked for by
       * handing the reader the far end's own routines to read. There is no
       * absence finding here and there must not be one -- a routine that never
       * writes `new T` can still get a `T` from a factory, so silence is the
       * only honest answer when nothing is found either way.
       *
       * A `planned` arrow keeps the confirmation and is refused the accusation,
       * as every other claim here is.
       */
      if (edge.claim === "builds" && (claimed || edge.state === "planned")) {
        const language = languageOf(fromFile);
        const noteBuilt = (why: ConstructsWithheld | EdgeSkipReason) => {
          if (claimed) claims.buildsWithheld[why] = (claims.buildsWithheld[why] ?? 0) + 1;
          unanswered(why);
        };

        if (fromEnd.symbols.length === 0 || toEnd.symbols.length === 0) {
          noteBuilt("endpoint-has-no-ref");
        } else if (!language) {
          noteBuilt("unreadable");
        } else {
          /*
           * The far end's routines, so the backwards verdict can rest on
           * something found. Every symbol the head's box stands for is offered
           * as a routine to read; the reader ignores the ones that are not.
           */
          const toLanguage = languageOf(toFile);
          const { verdict, ancestryUnanswered } = readConstructions(language, toLanguage);

          if (verdict.verdict === "confirmed") {
            if (claimed) claims.buildsConfirmed += 1;
            edgesChecked += 1;
            recordEdge(edge, fromNode, toNode, { kind: "confirmed" });
            continue;
          }
          /*
           * A Rust body the text found nothing in, or stopped reading, is a
           * question for rustc's build (#396): the live check starts it only
           * when some arrow asks.
           */
          if (claimed && language === "rust" && (verdict.verdict === "absent"
            || (verdict.verdict === "withheld" && /^(?:macro|computed|incomplete)$/.test(verdict.why)))) {
            claims.buildsCompilable += 1;
          }
          if (verdict.verdict === "withheld") {
            noteBuilt(verdict.why);
          } else if (verdict.verdict === "backwards") {
            edgesChecked += 1;
            const wasClaimed = baselineGraph?.edges.some(
              (was) => was.from === edge.from && was.to === edge.to && was.claim === "builds",
            );
            const fresh = baselineGraph !== undefined && !wasClaimed;
            recordEdge(edge, fromNode, toNode, { kind: "finding", finding: {
              from: fromPath,
              to: toPath,
              fromLabel: fromNode.label,
              toLabel: toNode.label,
              fromRef,
              toRef,
              kind: "builds-backwards",
              detail:
                (fresh ? "a claim written this turn is already wrong: " : "")
                + `this arrow says ${oneLine(fromNode.label) || fromPath} makes `
                + `${oneLine(toNode.label) || toPath}, and it is the other way round -- `
                + `${toPath} line ${verdict.evidence.line} writes `
                + `\`${verdict.evidence.wrote}\`. Turn the arrow round.`,
            }, rests: WRITTEN /* a construction found running the other way */ });
            continue;
          } else if (verdict.verdict === "refuted") {
            edgesChecked += 1;
            const wasClaimed = baselineGraph?.edges.some(
              (was) => was.from === edge.from && was.to === edge.to && was.claim === "builds",
            );
            const fresh = baselineGraph !== undefined && !wasClaimed;
            const maker = oneLine(fromNode.label) || fromPath;
            const made = oneLine(toNode.label) || toPath;
            const instead = verdict.evidence.made;
            recordEdge(edge, fromNode, toNode, { kind: "finding", finding: {
              from: fromPath,
              to: toPath,
              fromLabel: fromNode.label,
              toLabel: toNode.label,
              fromRef,
              toRef,
              kind: "builds-refuted",
              detail:
                (fresh ? "a claim written this turn is already wrong: " : "")
                + `this arrow says ${maker} makes ${made}, and ${maker}'s own code never creates one`
                + (instead.length > 0
                  ? ` -- it creates ${instead.slice(0, 3).map((one) => one.name).join(", ")} instead `
                    + `(${fromPath} line ${instead[0]!.line}: \`${instead[0]!.wrote}\`). `
                  : ". ")
                + `Getting one back from another function is not making it. `
                + `Point the arrow at what does create it, or remove it.`,
            }, rests: WRITTEN /* every construction in the body was read; one the text cannot name (`type(self)(..)`, `self.__class__(..)`) already withholds (#387) */ });
            continue;
          }
          if (claimed && ancestryUnanswered) claims.buildsUnsettled += 1;
          if (claimed && verdict.verdict === "absent" && verdict.notClosed) {
            claims.buildsNotClosed[verdict.notClosed] = (claims.buildsNotClosed[verdict.notClosed] ?? 0) + 1;
          }
          /*
           * `absent` and `cycle` are both silent here. Absent is now only what
           * a language without the absence licence gets, or a planned arrow;
           * a claimed arrow then reaches the gate below and is not verified.
           */
        }
      }

      /*
       * `@calls`: does the tail call the head?
       *
       * Read at the **from** end, like `builds`, and for the same reason: the
       * tail is the routine doing the work. This is the direction every diagram
       * already draws and the one the arrow already carries, which is why there
       * is no second word here -- "is called by" is the same fact read
       * backwards.
       *
       * `backwards` is asked for by handing the reader the far end's own source
       * and the names its box stands for -- a routine that never writes `b()`
       * can still reach `b` through a callback, so silence is the only honest
       * answer when nothing is found *by this question*.
       *
       * `refuted` (#233) is a second, later question, asked only when
       * `backwards` finds nothing: not "did the text happen to show a call"
       * but "was the tail's whole call set read, and is the head genuinely
       * absent from it". TS/TSX only, and it is a licence of its own
       * (docs/claim-vocabulary.md items 12-15) -- everywhere it does not
       * apply, silence is still the only honest answer when nothing is found
       * either way.
       *
       * `open` is what makes this word work at all. A name is very often
       * imported from a file that does not declare it -- a barrel, a re-export --
       * and without a way to read that one more file the reader answered
       * `absent` on 250 calls in one repository that are written in plain sight.
       * Each one of those is half of a false accusation.
       *
       * A `planned` arrow keeps the confirmation and is refused the accusation,
       * as every other claim here is.
       */
      if (edge.claim === "calls" && (claimed || edge.state === "planned")) {
        for (const name of toEnd.symbols) {
          const drawn = callsDrawn.get(edge.from) ?? new Set<string>();
          drawn.add(name);
          callsDrawn.set(edge.from, drawn);
        }
        const noteCalled = (why: CallsWithheld | EdgeSkipReason) => {
          if (claimed) claims.callsWithheld[why] = (claims.callsWithheld[why] ?? 0) + 1;
          unanswered(why);
        };

        if (fromEnd.symbols.length === 0 || toEnd.symbols.length === 0) {
          // One end names a file rather than a routine, so there is no body to
          // read or no name to look for.
          noteCalled("endpoint-has-no-ref");
        } else {
          /*
           * The **anchors**, which are repo-relative, and not `fromFile` /
           * `toFile`, which are absolute. `callSide` resolves through the
           * workspace, and the workspace refuses an absolute path by design --
           * so passing those made every real board answer `unreadable` while
           * every unit test passed, because a fake workspace resolves a
           * relative path to itself. The probe on this repository's own code is
           * what caught it.
           *
           * The identity matters twice over: a `CallSide.file` is compared
           * against the repo-relative file a dependency resolved to, so an
           * absolute one would never match even if it could be read.
           */
          const tail = callSide(fromAnchor, workspace, importCache.configs, options?.closedBodyReferee, true, overrides, stored);
          const head = callSide(toAnchor, workspace, importCache.configs, options?.closedBodyReferee);
          if (!tail || !head) {
            noteCalled("unreadable");
          } else {
            /*
             * What this word's readers say about the arrow, over one view of
             * the files: the workspace itself, or an owner view of it
             * (`owner.ts`) in which a `Type::method` end's other namesakes
             * cannot answer. Only the first view counts toward the tallies.
             */
            const readCalls = (
              tail: CallSide, head: CallSide & { ownerOnly?: boolean }, over: Workspace, counting: boolean,
            ): CallsVerdict => {
              const owner = ownerOf(toNode, toPath);
              const ruledBefore = classNamesRuledOut.count;
              let verdict: CallsVerdict = callsBetween(
                { ...tail, routine: fromEnd.symbols[0]! },
                { ...head, names: toEnd.symbols, ...(owner ? { owner } : {}) },
              );
              if (
                claimed && tail.language === "rust" && !tail.compiled?.()
                && (verdict.verdict === "withheld" || (verdict.verdict === "absent" && verdict.notClosed)
                  /*
                   * Or a red that passed a macro by reading its template
                   * (`macroNeverRuns`): rustc's list of the body sees what
                   * the expansion really calls, and judges it where there
                   * is one (#471). Counting it is what has a live check
                   * build the crate before the red is shown.
                   */
                  || ((verdict.verdict === "refuted" || verdict.verdict === "wrong-routine") && (verdict.evidence.inMacros ?? 0) > 0))
              ) {
                if (counting) claims.callsCompilable += 1;
              }
              if (claimed && counting && !options?.closedBodyReferee && (tail.language === "ts" || tail.language === "tsx")) {
                const why = verdict.verdict === "withheld" ? verdict.why : verdict.verdict === "absent" ? verdict.notClosed : undefined;
                if (why === "local-callee" || why === "computed" || why === "overridden") claims.callsTypeAskable += 1;
              }

              /*
               * A class at the head (#374): "main calls Parser" is true when
               * main creates a Parser or calls anything Parser declares.
               *
               * `callsBetween` asks only whether a call lands in the class's
               * file, which is neither half. A call to `p.parse()` landed there
               * and was never confirmed, and a struct literal, a subclass, an
               * inherited method or an `impl` two files away landed nowhere
               * near it -- so a correct arrow was called wrong. Now the two
               * halves are asked of what already reads them: the call list, for
               * a call that comes to rest on the class's own routine
               * (`callsIntoType`), and `@builds`' reading of the same body,
               * with every guard #362 gave it. Either one confirms. Wrong needs
               * all three: the old reading's own "no call reaches its file",
               * every call placed and none the class's, and `@builds` closing
               * on "creates none". So this can take a red away and never add
               * one: the bench's 4 reds it withdrew were wrong arrows whose
               * body names the class or could build it as a literal.
               */
              if (
                verdict.verdict !== "confirmed"
                && toEnd.symbols.every((name) => isTypeName(head.source, name, head.language))
              ) {
                // Rust has no inheritance: a trait's default method is held by
                // the trait, which `callsIntoType` treats as dispatch anyway.
                const inherits = head.language !== "rust" && toEnd.symbols.some((name) => {
                  const read = declaredBases(head.source, name, head.language);
                  return "why" in read || read.bases.length > 0;
                });
                const routine = fromEnd.symbols[0]!;
                const own = callsIntoType({ ...tail, routine }, { ...head, names: toEnd.symbols }, inherits);
                const made = own.verdict === "confirmed" ? undefined
                  : readConstructions(tail.language, head.language, true, tail, over).verdict;
                /*
                 * Rule 7 (batch 7): rustc's exact list says no call of the
                 * tail's is the type's, and it makes none. The old reading's
                 * doubt was about calls the text could not place, each of which
                 * that list has placed, so it no longer keeps the arrow open.
                 */
                if (own.verdict === "closed" && own.exact && made?.verdict === "refuted" && verdict.verdict === "absent") {
                  verdict = { verdict: "refuted", evidence: { routine, line: own.line, sites: own.sites } };
                }
                // The crate is built for such an arrow, so a live check can ask rustc's list (rule 7).
                if (claimed && counting && tail.language === "rust" && !tail.compiled?.() && own.verdict !== "confirmed"
                  && made?.verdict !== "confirmed") {
                  claims.callsCompilable += 1;
                }
                if (own.verdict === "confirmed") {
                  verdict = { verdict: "confirmed", evidence: own.evidence };
                } else if (made?.verdict === "confirmed") {
                  verdict = { verdict: "confirmed", evidence: {
                    name: made.evidence.name, inside: routine, line: made.evidence.line, wrote: made.evidence.wrote,
                  } };
                } else if (verdict.verdict === "backwards" && own.verdict === "closed") {
                  /*
                   * The class's code calls the tail, and every call the tail
                   * makes was placed and none is the class's: turn it round.
                   * "Turn it round" says the forward call is absent, and before
                   * this reading nothing could see the forward half of vite's
                   * `ModuleGraph` pairs -- each side calling the other -- so 204
                   * correct arrows said it (`measure:builds-absent
                   * --word=calls`). A forward reading that is still open is
                   * quiet below instead, with its reason, which is also what
                   * lets a live check put the open call to a language server.
                   */
                } else if (own.verdict === "open") {
                  /*
                   * A forward doubt no compiler can settle -- `x()(n)`, a call
                   * nothing names (#400) -- is not the one to report when the
                   * class's reading stopped on a value whose type a compiler
                   * can give: that answer is what can still confirm it, and a
                   * live check asks only for the reasons it is shown. nest's
                   * `RouterExplorer -> RoutePathFactory` went unconfirmed so.
                   */
                  const answerable = own.why === "receiver" || own.why === "abstract-receiver";
                  if (verdict.verdict !== "withheld" || answerable) verdict = { verdict: "absent", notClosed: own.why };
                } else if (made?.verdict !== "refuted"
                  // A class at the tail with no routine of its own (its whole code was read: `own` closed) creates nothing.
                  && !(own.verdict === "closed" && made?.verdict === "withheld" && made.why === "no-body" && typeTailRoutineCount(tail.source, tail.language, routine) === 0)) {
                  if (verdict.verdict !== "withheld") verdict = { verdict: "absent", notClosed: "may-create" };
                } else if (verdict.verdict === "refuted") {
                  /*
                   * Rust runs a type's trait methods without a call written:
                   * `a >= b` runs a derived `PartialOrd`, a scope's end runs
                   * `Drop`. The red already needs rustc's body for the routine
                   * (`@builds`' "creates none"), and if that body so much as
                   * names the type, the text's closed list is not the whole of
                   * it -- regex's `special.rs#matches` compares `StateID`s and
                   * writes none (#374, `measure:builds-absent --word=calls`).
                   */
                  const compiled = tail.language === "rust" ? compiledBodiesFor({ ...tail, routine }, toEnd.symbols) : undefined;
                  /*
                   * With the exact list (batch 7, rule 7), what runs is on the
                   * call lines, and a `drop` of a type that writes `Drop`
                   * (`closedByRustc` asked that already, for `own` to close):
                   * a type the body only names -- a local's, a return type --
                   * runs nothing. Without it, any word of the body still counts.
                   */
                  const named = compiled?.bodies.some((body) => toEnd.symbols.some((name) => (compiled.exact && own.exact
                    ? body.callWords.has(name) : body.words.has(name))
                    || body.calls.some((call) => call.kind === "named" && call.through === name)));
                  // A red that read calls by their names keeps the places, so the compilers are asked before it shows.
                  const untypedAt = [...(verdict.evidence.untypedAt ?? []), ...(verdict.evidence.ruledOutAt ?? []), ...(own.untypedAt ?? [])];
                  verdict = named
                    ? { verdict: "absent", notClosed: "called-implicitly" }
                    : { verdict: "refuted", evidence: { routine, line: own.line, sites: own.sites, ...(untypedAt.length > 0 ? { untypedAt } : {}) } };
                }
                /*
                 * About to accuse, and the tail is a method that uses its own
                 * object in a way that runs one of the class's methods with no
                 * call written: `with self:` enters it. Then the class is what
                 * runs. rich's `Console.control -> Console` was red so.
                 */
                if ((verdict.verdict === "refuted" || verdict.verdict === "backwards" || verdict.verdict === "wrong-routine")
                  && ownObjectRunsUnwritten(tail.source, routine, tail.language, toEnd.symbols, head, tail, (holder) => mayBeAKindOf(tail, holder, head, toEnd.symbols))) {
                  verdict = { verdict: "absent", notClosed: "called-implicitly" };
                }
                // "Creates none" in Rust waits on the compiler, which a live check starts only when asked.
                if (claimed && own.verdict === "closed" && made?.verdict === "absent" && made.awaitsCompiler) {
                  if (counting) claims.callsCompilable += 1;
                }
                /*
                 * A reading the name test helped close, on a pass with no
                 * compiler, still has questions for one -- where the calls it
                 * read by their names go, and (Rust) what the body makes --
                 * whatever reason it now shows. Without this the arrow stops at
                 * "may still create one" and no compiler is ever started
                 * (`wouldHelp` reads the reason shown, not the reasons passed).
                 */
                if (claimed && counting && verdict.verdict !== "confirmed") {
                  const rested = classNamesRuledOut.count > ruledBefore || (own.verdict === "closed" && (own.untypedAt?.length ?? 0) > 0);
                  if (rested && !options?.closedBodyReferee) claims.callsTypeAskable += 1;
                  if (tail.language === "rust" && !tail.compiled?.() && verdict.verdict === "absent" && own.verdict !== "open") claims.callsCompilable += 1;
                }
              }

              /*
               * A type alias at the head (#476): answered the way an interface
               * there is, which is never with a red.
               *
               * The readings above take the head for a routine that has to be
               * called by its own name, and an alias is never called by its own
               * name. `viaConst` calling `handle`, declared as a `Handler`, *is*
               * calling a Handler, and it went red as "the one that reaches
               * a.ts calls `handle`" -- while the same arrow at an interface was
               * "not sure", because a literal may make one and a value of it may
               * be what is called. Both hold for an alias whatever it names: a
               * function type or a call signature (any value of it, under any
               * name), an object type (a literal), a union or an intersection
               * (any member), a generic (what it names), another type (a
               * declaration somewhere else). So the shape is not read; the
               * accusations are withheld, and a confirmation stands.
               *
               * Any one name is enough. A box standing for several names, one of
               * them an alias, may be drawn at the alias, and a red would be an
               * answer about the others.
               */
              if (
                (verdict.verdict === "refuted" || verdict.verdict === "wrong-routine" || verdict.verdict === "backwards")
                && toEnd.symbols.some((name) => onlyATypeAlias(head.source, name, head.language))
              ) {
                verdict = { verdict: "absent", notClosed: "type-alias" };
              }
              return verdict;
            };
            /*
             * A type alias at the tail runs nothing (fill study, 2026-11):
             * TanStack's `Action`, a union of action interfaces, was read
             * through code around it and "`Action` calls `Mutation`" came
             * back green. Not read, so the kind check below has the last
             * word -- which for an alias is "not sure", as nothing measured
             * lets it call one the wrong kind of end.
             */
            let verdict: CallsVerdict = fromEnd.symbols.every((name) => onlyATypeAlias(tail.source, name, tail.language))
              ? { verdict: "withheld", why: "not-a-routine" }
              : readCalls(tail, head, workspace, true);
            /*
             * An end written `Type::method` confirms only through that type's
             * own `method` (`owner.ts`). Asked again over a view of the files
             * in which no other declaration of the name can answer; if that
             * view does not confirm, the arrow is "not sure". Every other
             * verdict is the plain reading's, so this takes a green away and
             * never adds a red (#409).
             *
             * And "it is the other way round" stands only where that view
             * finds the call running back too: from the head's own routine,
             * to the tail's own. rich's `Progress.get_default_columns ->
             * BarColumn.__init__` was turned round because `Progress.__init__`
             * calls `get_default_columns` -- another class's `__init__`
             * (`measure:calls-at-run-time --names=qualified`). Over the view
             * the answer is the view's own: the owner's call running back, a
             * body that reaches neither way, or not sure -- a red only where
             * the plain reading already gave one, and never a green.
             */
            if (verdict.verdict === "confirmed" || verdict.verdict === "backwards") {
              const masks = new Map<string, string>();
              const ends = [
                { file: fromFile, name: fromEnd.symbols[0], owner: ownerOf(fromNode, fromPath) },
                { file: toFile, name: toEnd.symbols[0], owner: ownerOf(toNode, toPath) },
              ];
              for (const [at, end] of ends.entries()) {
                const other = ends[1 - at]!;
                const language = languageOf(end.file);
                if (!end.owner || !end.name || !language) continue;
                /*
                 * The other end is the same name in the same file: its own
                 * declaration stays in sight, or the view would hide the
                 * caller of `super().__init__()` along with the callee's
                 * namesakes. Written with no owner, there is no telling which
                 * declaration it is, and nothing is hidden for this end.
                 */
                const same = other.file === end.file && other.name === end.name;
                if (same && !other.owner) continue;
                const view = ownerView(masks.get(end.file) ?? workspace.read(end.file), language, end.name, end.owner,
                  same ? [other.owner!] : []);
                if (view !== undefined) masks.set(end.file, view);
              }
              if (masks.size > 0) {
                const over: Workspace = {
                  resolve: (relative) => workspace.resolve(relative),
                  stat: (absolute) => workspace.stat(absolute),
                  read: (absolute) => masks.get(absolute) ?? workspace.read(absolute),
                  list: (absolute) => workspace.list(absolute),
                };
                const ownTail = callSide(fromAnchor, over, importCache.configs, options?.closedBodyReferee, true, overrides, stored);
                const ownHead = callSide(toAnchor, over, importCache.configs, options?.closedBodyReferee);
                /*
                 * rustc's call list stays: it is matched to declarations in
                 * the text it is handed, so over this view it reads only the
                 * owner's body and counts only a call to the owner's routine
                 * (`compiledBodiesOf`, `ownCallIn`). Without it, a call only
                 * rustc can see -- one inside a macro -- could never confirm
                 * the owner's own routine (`calls-compiled-rust.test.ts`).
                 */
                const strict = ownTail && ownHead
                  ? readCalls(ownTail, { ...ownHead, ownerOnly: true }, over, false)
                  : undefined;
                if (verdict.verdict === "confirmed") {
                  if (strict?.verdict !== "confirmed") verdict = { verdict: "withheld", why: "other-owner" };
                } else {
                  verdict = strict && strict.verdict !== "confirmed" ? strict : { verdict: "withheld", why: "other-owner" };
                }
              }
            }

            /*
             * The chain an accusation has to rule out before it may be made.
             *
             * Both of this word's "wrong" verdicts are about the *direct*
             * call, and both are read by the person holding the board as
             * "this arrow is wrong". They are not the same thing. A routine
             * that calls a helper that calls the far end has an arrow drawn
             * one level too high, and a red is the wrong answer to it:
             * `measure:reach` put 1,002 genuinely-reaching pairs in front of
             * `@calls` and 61 came back `refuted`, one `backwards`.
             *
             * Asked lazily, and only where something is about to accuse.
             * This walk reads bodies across files, which is worth doing to
             * stop a red and not worth doing to decorate a silence.
             */
            const reaching = () => reachBetween(
              { ...tail, routine: fromEnd.symbols[0]! },
              { ...head, names: toEnd.symbols },
              { cache: reachCache, ...declarationAsked },
            );
            /**
             * What a `calls-refuted` rests on (#393): every call written was
             * read, and a call the language or outside code makes without it
             * being written is the one thing a compiler is asked about.
             *
             * A red that read calls on values nothing could type by their
             * names alone asks too: where each of them goes. It stands on
             * what is written whatever the answer, unless the compiler puts
             * one of them on the far end itself -- and asking is what has a
             * live check start a compiler at all, whose placements let the
             * route check find the hops a red then shows.
             */
            const askUntyped = (untypedAt: ReadonlyArray<{ start: number; end: number }>) =>
              (referee: ClosedBodyReferee): CompilerSaid => {
                for (const at of untypedAt) {
                  const placed = referee.declarationAt?.(fromPath, at);
                  if (!placed || placed === "outside" || placed.file !== toPath) continue;
                  const landed = routineDeclaredOn(head.source, head.language, placed.line);
                  if (landed && toEnd.symbols.includes(landed.name)) {
                    return { does: true, said: `the compiler places a call on an untyped value at ${landed.name}, ${toPath} line ${placed.line}` };
                  }
                  // A class at the head is reached by a call placed on a routine it holds.
                  const holderName = landed?.holder ? (landed.holder.childForFieldName("name") ?? landed.holder.childForFieldName("type"))?.text : undefined;
                  if (landed && holderName !== undefined && toEnd.symbols.some((name) => holderName === name || new RegExp(`(^|[^\\w$])${name}([^\\w$]|$)`).test(holderName))) {
                    return { does: true, said: `the compiler places a call on an untyped value at ${holderName}.${landed.name}, ${toPath} line ${placed.line}` };
                  }
                }
                return { does: undefined, said: "the compiler places none of the calls on untyped values at the far end" };
              };
            /*
             * The same for a near miss (`wrong-routine`) whose head the
             * language runs unwritten: a call landing on another routine of
             * the far end's file rules out nothing a `with` runs beside it.
             */
            const refutedRests = (evidence: Pick<CallsRefutedEvidence, "implicit" | "untypedAt" | "ruledOutAt">): RedRests => ({
              written: !evidence.implicit,
              unwritten: evidence.implicit?.outside
                ? `a call code outside the repository may make on a value handed to it (\`${evidence.implicit.name}\`)`
                : `a call the language makes without it being written (\`${evidence.implicit?.name}\`)`,
              ...(evidence.implicit ? {
                ask: (referee: ClosedBodyReferee) => askMember(
                  referee,
                  evidence.implicit!.values.map((one) => ({ file: fromPath, name: one.name, at: one })),
                  evidence.implicit!.name,
                  declaredIn(workspace.read(toFile), languageOf(toFile) ?? "python", toPath, evidence.implicit!.name),
                ),
              } : evidence.untypedAt || evidence.ruledOutAt
                ? { ask: askUntyped([...(evidence.untypedAt ?? []), ...(evidence.ruledOutAt ?? [])]) }
                : {}),
            });
            /**
             * Whether the tail's own body rules out a direct call, asked when
             * the far end was found calling back (`backwards`), which is read
             * before the tail's calls are closed. The same closed reading
             * `refuted` and `wrong-routine` stand on, with the call the other
             * way set aside. Not for a class or an alias at the far end: the
             * readings that make those red are not this one.
             */
            const forwardClosed = (hops: ReachHop[]) => {
              if (toEnd.symbols.some((name) => isTypeName(head.source, name, head.language)
                || onlyATypeAlias(head.source, name, head.language))) return undefined;
              const forward = callsBetween({ ...tail, routine: fromEnd.symbols[0]! }, { ...head, names: toEnd.symbols }, false);
              if (forward.verdict === "wrong-routine") {
                return { rests: forward.evidence.implicit ? refutedRests(forward.evidence) : WRITTEN, sites: forward.evidence.sites, hops };
              }
              if (forward.verdict === "refuted") return { rests: refutedRests(forward.evidence), sites: forward.evidence.sites, hops };
              return undefined;
            };
            /**
             * Whether the route's first step is a call the tail writes and the
             * closed reading placed at that routine: the same line, the same
             * name, the same file. A route that leaves the tail any other way
             * -- a routine handed to a library that runs it (`pipe(xs,
             * helper)`), a `.call` on a field whose value the walk placed by
             * name while the closed reading placed it outside -- is a route two
             * readers disagree about, and the far end may be what runs. So is
             * one whose first call is spelled like something that runs by name
             * or runs its receiver (`getattr`, `.call`): #470's refusals, and
             * on a live TypeScript check `this.derivation.call(..)` on a field
             * holding a function is placed at the repository's `call` method.
             */
            const leavesByAWrittenCall = (hops: ReadonlyArray<{ file: string; routine: string; line: number }>): boolean => {
              const first = hops[0];
              if (!first) return false;
              const reading = callSitesIn(tail);
              if (!reading.read) return false;
              if (spelledLikeARunner(first.routine, tail.language)) return false;
              return reading.bodies.some((body) => body.sites.some((site) =>
                site.line === first.line && site.file === first.file && site.name === first.routine));
            };
            /**
             * What an arrow over a longer route gets -- unless the arrow
             * already says it is this route (#375). `via` naming the routines
             * the walk went through is a summary drawn on purpose, and the
             * walk is that route checked, every hop a placed call.
             *
             * `settled` is the closed reading that ruled the direct call out:
             * every call the tail makes was read and placed, and none is the
             * far end. With it the arrow is wrong (2026-11-08: a plain arrow
             * means direct), and the red shows the hops it found, because the
             * route is the fix. Without it -- a backwards verdict whose
             * forward body did not close -- a direct call is still possible,
             * so the route is a note and the arrow is not sure.
             */
            const oneLevelUp = (
              via: string[],
              hops: number,
              settled?: { rests: RedRests; sites: number; hops: ReadonlyArray<{ file: string; routine: string; line: number }> },
            ): EdgeOutcome => {
              if (viaNamesRoute(edge.via, via)) {
                if (claimed) claims.callsConfirmed += 1;
                return { kind: "confirmed" };
              }
              // A route of one step is the far end reached straight from the
              // tail -- handed on by name, say -- which is no proof of "not directly".
              if (settled && via.length > 2 && leavesByAWrittenCall(settled.hops)) {
                return {
                  kind: "finding",
                  finding: {
                    from: fromPath,
                    to: toPath,
                    fromLabel: fromNode.label,
                    toLabel: toNode.label,
                    fromRef,
                    toRef,
                    kind: "calls-indirect",
                    detail: notDirectSentence("calls", via, `${edge.from} -> ${edge.to}`, settled.sites),
                    route: via,
                  },
                  rests: settled.rests,
                };
              }
              return {
                kind: "finding",
                finding: {
                  from: fromPath,
                  to: toPath,
                  fromLabel: fromNode.label,
                  toLabel: toNode.label,
                  fromRef,
                  toRef,
                  kind: "calls-one-level-up",
                  detail:
                    `this arrow says ${oneLine(fromNode.label) || fromPath} calls `
                    + `${oneLine(toNode.label) || toPath}, and it does not call it directly -- `
                    + `it gets there in ${hops} step${hops === 1 ? "" : "s"}, through `
                    + `${via.join(" -> ")}. Draw the hop, or leave the arrow where it is and `
                    + `read it as the whole path.`,
                  route: via,
                },
                // Advisory: never a red, so the gate does not read it.
                rests: WRITTEN,
              };
            };

            if (verdict.verdict === "confirmed") {
              if (claimed) claims.callsConfirmed += 1;
              edgesChecked += 1;
              recordEdge(edge, fromNode, toNode, { kind: "confirmed" });
              continue;
            }
            /*
             * A routine that picks its callee out of a table can neither
             * confirm nor refute "calls this one" (#375), and reaches here
             * as a withheld verdict or an absence that could not close. When
             * the table is written down and holds the far end, the true
             * drawing is an arrow to each choice; `choices.ts` reads which,
             * and the draw-time result says so. No verdict is touched.
             */
            const notePicks = () => {
              if (edge.state === "planned") return;
              for (const choice of runTimeChoices(tail.source, tail.language, fromEnd.symbols[0]!)) {
                if (!toEnd.symbols.some((name) => choice.names.includes(name))) continue;
                picks.set(`${edge.from} | ${choice.table}`, {
                  node: edge.from, label: oneLine(fromNode.label) || edge.from, table: choice.table, names: choice.names,
                });
              }
            };

            if (verdict.verdict === "withheld") {
              noteCalled(verdict.why);
              notePicks();
            } else if (verdict.verdict === "backwards" && edge.state !== "planned") {
              /*
               * A `planned` arrow reaching here is a sketch whose code went in
               * the other direction, and it falls through to silence -- the
               * accusation is refused for a plan exactly as it is for every
               * other claim, because a red about a plan is a lie about a plan.
               *
               * And "turn the arrow round" is wrong advice when the arrow also
               * runs forwards through a chain. Both calls are real then, and
               * the board drew the one the reader could not see in one hop.
               */
              const alsoForward = reaching();
              if (alsoForward.verdict === "reached") {
                edgesChecked += 1;
                recordEdge(edge, fromNode, toNode,
                  oneLevelUp(alsoForward.via, alsoForward.hops.length, forwardClosed(alsoForward.hops)));
                continue;
              }
              edgesChecked += 1;
              const wasClaimed = baselineGraph?.edges.some(
                (was) => was.from === edge.from && was.to === edge.to && was.claim === "calls",
              );
              const fresh = baselineGraph !== undefined && !wasClaimed;
              recordEdge(edge, fromNode, toNode, { kind: "finding", finding: {
                from: fromPath,
                to: toPath,
                fromLabel: fromNode.label,
                toLabel: toNode.label,
                fromRef,
                toRef,
                kind: "calls-backwards",
                detail:
                  (fresh ? "a claim written this turn is already wrong: " : "")
                  + `this arrow says ${oneLine(fromNode.label) || fromPath} calls `
                  + `${oneLine(toNode.label) || toPath}, and it is the other way round -- `
                  + `${toPath} line ${verdict.evidence.line} writes `
                  + `\`${verdict.evidence.wrote}\`. Turn the arrow round.`,
              }, rests: verdict.ruledOutAt
                /* a call found running the other way, past a forward call ruled out by what it passes: asks, as `refutedRests` does */
                ? { written: true, ask: askUntyped(verdict.ruledOutAt) }
                : WRITTEN /* a call found running the other way */ });
              continue;
            }
            if (verdict.verdict === "wrong-routine" && edge.state !== "planned") {
              /*
               * The near miss (#329). Every guard `refuted` below carries
               * applies here unchanged, for the same reasons: a plan is not
               * accused, and an arrow that reaches the far end through a
               * chain is drawn one level too high rather than wrongly -- and
               * this verdict is a likelier way to meet that shape than
               * `refuted` is, because the call landing in the far file is
               * often the first hop of exactly such a chain.
               */
              const throughAChain = reaching();
              if (throughAChain.verdict === "reached") {
                edgesChecked += 1;
                recordEdge(edge, fromNode, toNode, oneLevelUp(throughAChain.via, throughAChain.hops.length,
                  { rests: verdict.evidence.implicit ? refutedRests(verdict.evidence) : WRITTEN, sites: verdict.evidence.sites, hops: throughAChain.hops }));
                continue;
              }
              edgesChecked += 1;
              const wasClaimed = baselineGraph?.edges.some(
                (was) => was.from === edge.from && was.to === edge.to && was.claim === "calls",
              );
              const fresh = baselineGraph !== undefined && !wasClaimed;
              const near = verdict.evidence.reached;
              const two = near.slice(0, 2);
              const named = two.map((one) => `\`${one.name}\``).join(" and ");
              const where = `${fromPath} line${two.length === 1 ? "" : "s"} `
                + two.map((one) => one.line).join(" and ");
              recordEdge(edge, fromNode, toNode, { kind: "finding", finding: {
                from: fromPath,
                to: toPath,
                fromLabel: fromNode.label,
                toLabel: toNode.label,
                fromRef,
                toRef,
                kind: "calls-wrong-routine",
                detail:
                  (fresh ? "a claim written this turn is already wrong: " : "")
                  + `this arrow says ${oneLine(fromNode.label) || fromPath} calls `
                  + `${oneLine(toNode.label) || toPath}, and every call `
                  + `${verdict.evidence.routine} makes was checked -- ${verdict.evidence.sites} of `
                  + `them. ${near.length === 1 ? "The one that reaches" : "The ones that reach"} `
                  + `${toPath} ${near.length === 1 ? "calls" : "call"} ${named}, not `
                  + `${toEnd.symbols.join(" or ")} -- ${where}. Point the arrow at `
                  + `${near[0]!.name}, or call ${toEnd.symbols[0]!} from `
                  + `${verdict.evidence.routine}.`,
              }, rests: verdict.evidence.implicit
                /* the head is a method the language runs unwritten: asks, as `refutedRests` does */
                ? refutedRests(verdict.evidence)
                : verdict.evidence.untypedAt || verdict.evidence.ruledOutAt
                /* a call found landing on another routine, with calls read by name or ruled out by what they pass: asks, as `refutedRests` does */
                ? { written: true, ask: askUntyped([...(verdict.evidence.untypedAt ?? []), ...(verdict.evidence.ruledOutAt ?? [])]) }
                : WRITTEN /* a call found landing on another routine */ });
              continue;
            }
            if (verdict.verdict === "refuted" && edge.state !== "planned") {
              /*
               * A `planned` arrow reaching here is a sketch the code has not
               * caught up to; refused for the same reason `backwards` is
               * above -- a red about a plan is a lie about a plan.
               *
               * And the chain, for the reason `reaching` gives: every call
               * this routine makes was read and none of them is the far end,
               * which is true and is not the whole truth when one of them
               * leads there.
               */
              /*
               * A value at the far end that the tail never names
               * (`valueNeverNamed`) waits for the wrong-kind check below, as a
               * call landing beside the head does: "that holds data, and
               * cannot be called" is the better sentence wherever it can be
               * said, and it was the one these arrows had. The route is asked
               * only once that check has passed.
               */
              const throughAChain = verdict.evidence.valueNeverNamed ? undefined : reaching();
              if (throughAChain?.verdict === "reached") {
                edgesChecked += 1;
                recordEdge(edge, fromNode, toNode, oneLevelUp(throughAChain.via, throughAChain.hops.length,
                  { rests: refutedRests(verdict.evidence), sites: verdict.evidence.sites, hops: throughAChain.hops }));
                continue;
              }
              const wasClaimed = baselineGraph?.edges.some(
                (was) => was.from === edge.from && was.to === edge.to && was.claim === "calls",
              );
              const fresh = baselineGraph !== undefined && !wasClaimed;
              const refute = () => { edgesChecked += 1; recordEdge(edge, fromNode, toNode, { kind: "finding", finding: {
                from: fromPath,
                to: toPath,
                fromLabel: fromNode.label,
                toLabel: toNode.label,
                fromRef,
                toRef,
                kind: "calls-refuted",
                detail:
                  (fresh ? "a claim written this turn is already wrong: " : "")
                  + `this arrow says ${oneLine(fromNode.label) || fromPath} calls `
                  + `${oneLine(toNode.label) || toPath}, `
                  + (verdict.evidence.valueNeverNamed
                    ? `and \`${toEnd.symbols[0]!}\` in ${toPath} is a value, not a routine. Code calls what a value holds by `
                      + `writing its name, and nothing in ${verdict.evidence.routine} writes \`${toEnd.symbols[0]!}\`. `
                    : `and every call `
                      + `${verdict.evidence.routine} makes was checked -- ${verdict.evidence.sites} of `
                      + `them${throughDispatch(verdict.evidence.dispatched, verdict.evidence.untyped, verdict.evidence, toEnd.symbols)}, ${landedBeside(verdict.evidence.elsewhere, toPath, toEnd.symbols)}. `)
                  + `${fromPath} line ${verdict.evidence.line} is where ${verdict.evidence.routine} is declared.`,
              }, rests: refutedRests(verdict.evidence) }); };
              if (verdict.evidence.valueNeverNamed) {
                besideTheHead = () => {
                  const route = reaching();
                  if (route.verdict !== "reached") { refute(); return; }
                  edgesChecked += 1;
                  recordEdge(edge, fromNode, toNode, oneLevelUp(route.via, route.hops.length,
                    { rests: refutedRests(verdict.evidence), sites: verdict.evidence.sites, hops: route.hops }));
                };
              } else if (verdict.evidence.elsewhere) besideTheHead = refute;
              else { refute(); continue; }
            }
            /*
             * `absent` is silent here. That is the point of the word: not
             * finding a call is not evidence there is none. A claimed arrow
             * then reaches the gate below and is not verified; a plan takes
             * the ordinary channels as it always did.
             *
             * What is no longer silent is *why* (#324). Reaching this line
             * means the tail's call list could not be closed, and the reason
             * is the whole of what decides whether this arrow is fixable:
             * "we could not work out what `self.inner` is" is a piece of
             * work, "the language has no licence" is a different one, and
             * "no call found" is neither. Before this the three were one
             * answer, and 170 of the 249 `@calls` mistakes `bench:planted`
             * misses carried no reason of any kind.
             *
             * It does not change the verdict and must not: this is a
             * sentence attached to a silence, not a new accusation.
             */
            if (verdict.verdict === "absent" && verdict.notClosed) {
              if (claimed) {
                claims.callsNotClosed[verdict.notClosed] =
                  (claims.callsNotClosed[verdict.notClosed] ?? 0) + 1;
              }
              unanswered(NOT_CLOSED_WORDS[verdict.notClosed]);
              notePicks();
            }
          }
        }
      }

      /*
       * `@accesses`: does the tail read the member the arrow names off the
       * head's type?
       *
       * The one claim here whose two ends stand on different footings, and the
       * only one whose accusation is read at the **to** end while its
       * confirmation needs both. The tail is the routine doing the reading and
       * the head is the type the member belongs to, so the arrow runs the same
       * way `builds` and `calls` do -- the thing doing the work first.
       *
       * The member is on the arrow's **label**, which is the one place in this
       * file a claim takes an argument from the prose: `width @accesses`. There
       * is no second field to keep in sync and no `customData` spelling of it,
       * for the reason `claim.ts` gives about the label being the human's way in
       * -- strip `customData` off a board and the arrow still says what it
       * claimed, and here that includes what it claimed *about*.
       *
       * An `@accesses` arrow with no member on it can never be read at either
       * end, so it is loud rather than quiet: the same treatment `holds` gives a
       * category error, and for the same reason. A claim nothing can ever read
       * looks exactly like a claim that passed.
       *
       * A `planned` arrow is refused the accusation and keeps the confirmation,
       * exactly as every other claim here is: sketching a member that does not
       * exist yet is what a plan is for.
       */
      if (edge.claim === "accesses" && (claimed || edge.state === "planned")) {
        const language = languageOf(fromFile);
        const toLanguage = languageOf(toFile);
        const noteRead = (why: AccessesWithheld | EdgeSkipReason) => {
          if (claimed) claims.accessesWithheld[why] = (claims.accessesWithheld[why] ?? 0) + 1;
          unanswered(why);
        };

        if (fromEnd.symbols.length === 0 || toEnd.symbols.length === 0) {
          // One end names a file rather than a routine or a type, so there is
          // no body to read or no member list to look in.
          noteRead("endpoint-has-no-ref");
        } else if (!language || !toLanguage) {
          noteRead("unreadable");
        } else {
          /*
           * A TypeScript type with a parent: its members are partly the
           * parents', and the compiler can list them (#398). A pass with no
           * compiler counts the arrow, so a live check starts one.
           */
          const referee = options?.closedBodyReferee;
          const typescriptEnd = toLanguage === "ts" || toLanguage === "tsx";
          const verdict = memberAccesses(
            workspace.read(fromFile), fromEnd.symbols[0]!, edge.label, language,
            { source: workspace.read(toFile), names: toEnd.symbols, language: toLanguage },
            typescriptEnd && referee?.memberAt && referee.ancestorsAt && referee.parentsOutsideAt ? {
              memberAt: (at, name) => referee.memberAt!(toAnchor, at, name),
              ancestorsAt: (at) => referee.ancestorsAt!(toAnchor, at),
              parentsOutsideAt: (at) => referee.parentsOutsideAt!(toAnchor, at),
              read: (file) => {
                const absolute = workspace.resolve(file);
                return absolute !== undefined && workspace.stat(absolute) === "file" ? workspace.read(absolute) : undefined;
              },
            } : undefined,
          );
          if (claimed && typescriptEnd && verdict.verdict === "withheld" && verdict.why === "inherited") {
            claims.endsUnsettled += 1;
          }

          if (verdict.verdict === "confirmed") {
            if (claimed) claims.accessesConfirmed += 1;
            edgesChecked += 1;
            recordEdge(edge, fromNode, toNode, { kind: "confirmed" });
            continue;
          }
          if (verdict.verdict === "withheld") {
            noteRead(verdict.why);
            /*
             * The two refusals that can never come good, and so the two that
             * are said out loud. Every other reason here means the code might
             * be hiding the answer -- an alias, a parent class, an index
             * signature -- and the arrow could go green tomorrow without
             * anybody touching the board.
             *
             * These cannot. A routine has no members however it is edited, and
             * an arrow that names nothing has nothing to name however the code
             * changes. Both are the board being wrong rather than the code, so
             * neither is a red: a red says the code disagrees, and the code has
             * not been asked anything.
             */
            if (verdict.why === "not-a-type" && claimed) {
              garbledClaims.push({
                on: "arrow",
                label: `${oneLine(fromNode.label) || edge.from} → ${oneLine(toNode.label) || edge.to}`,
                written: "accesses",
                detail: `@accesses says ${oneLine(fromNode.label) || fromPath} reads a member off `
                  + `${oneLine(toNode.label) || toPath}, and ${oneLine(toNode.label) || toPath} is a `
                  + `function rather than a type. A function has no members, so nothing can ever `
                  + `read this claim. Point the arrow at the type the member belongs to, or drop it.`,
              });
            }
            if (verdict.why === "no-member-named" && claimed) {
              garbledClaims.push({
                on: "arrow",
                label: `${oneLine(fromNode.label) || edge.from} → ${oneLine(toNode.label) || edge.to}`,
                written: "accesses",
                detail: "@accesses has to name the member, on the arrow's label — "
                  + `\`width @accesses\`. ${edge.label ? `"${oneLine(edge.label)}" is prose rather than `
                    + "a member name" : "This arrow's label names none"}, so there is nothing to look `
                  + "for at either end and nothing is checking it. Write the member, or drop the claim.",
              });
            }
          } else if (edge.state === "planned") {
            noteRead("no-function-body");
          } else if (verdict.verdict === "no-such-member") {
            edgesChecked += 1;
            /*
             * A claim written this turn gets its own opening, for the reason
             * every other accusation here does: the first check to see it runs
             * moments after an agent wrote it, and a bare "this is wrong" then
             * reads as the tool accusing somebody of something it wrote itself.
             */
            const wasClaimed = baselineGraph?.edges.some(
              (was) => was.from === edge.from && was.to === edge.to && was.claim === "accesses",
            );
            const fresh = baselineGraph !== undefined && !wasClaimed;
            recordEdge(edge, fromNode, toNode, { kind: "finding", finding: {
              from: fromPath,
              to: toPath,
              fromLabel: fromNode.label,
              toLabel: toNode.label,
              fromRef,
              toRef,
              kind: "accesses-absent",
              detail:
                (fresh ? "a claim written this turn is already wrong: " : "")
                + `this arrow says ${oneLine(fromNode.label) || fromPath} reads `
                + `\`${oneLine(edge.label ?? "")}\` off ${oneLine(toNode.label) || toPath}, and `
                + `${toPath} declares ${verdict.members ? `\`${verdict.members}\`` : "nothing"}, `
                + "which does not include it. Either the member was renamed, or the arrow points "
                + "at the wrong type.",
            }, rests: {
              // The member list is read off the declaration (#393): written.
              // The compiler is still asked, and a member it finds withdraws.
              written: true,
              ask: (referee) => askHasMember(
                referee,
                (declaredShapes(workspace.read(toFile), languageOf(toFile) ?? "ts")?.get(toEnd.symbols[0]!.split(/::|\./).pop()!) ?? [])
                  .map(({ nameNode }) => ({
                    file: toPath, name: toEnd.symbols[0]!,
                    at: { start: nameNode.startIndex, end: nameNode.startIndex + nameNode.text.length },
                  })),
                memberNamed(edge.label) ?? "",
              ),
            } });
            continue;
          } else if (verdict.verdict === "not-read") {
            const member = memberNamed(edge.label) ?? "";
            const helper = helperReading(
              fromPath, verdict.evidence, member, workspace, importCache.configs, options?.closedBodyReferee,
            );
            /*
             * It hands the Config whole to something that may read every
             * field of it (#388): silent, like a helper that reads it.
             */
            const whole = "unseen" in helper
              ? handsWhole(
                fromPath, verdict.evidence, member,
                { file: toPath, source: workspace.read(toFile), language: toLanguage, names: toEnd.symbols },
                workspace, importCache.configs, options?.closedBodyReferee,
              )
              : undefined;
            if ("unseen" in helper && whole === undefined) {
              edgesChecked += 1;
              const wasClaimed = baselineGraph?.edges.some(
                (was) => was.from === edge.from && was.to === edge.to && was.claim === "accesses",
              );
              const fresh = baselineGraph !== undefined && !wasClaimed;
              const { routine, line, reads } = verdict.evidence;
              const target = oneLine(toNode.label) || toPath;
              recordEdge(edge, fromNode, toNode, { kind: "finding", finding: {
                from: fromPath,
                to: toPath,
                fromLabel: fromNode.label,
                toLabel: toNode.label,
                fromRef,
                toRef,
                kind: "accesses-not-read",
                detail:
                  (fresh ? "a claim written this turn is already wrong: " : "")
                  + `this arrow says ${oneLine(fromNode.label) || fromPath} reads \`${member}\` off `
                  + `${target}, and nothing in ${routine} is called \`${member}\` -- it reads ${reads} `
                  + `other member${reads === 1 ? "" : "s"}, and none of them is this one. `
                  + `${fromPath} line ${line} is where ${routine} is declared.`
                  + (helper.unseen > 0
                    ? ` It also calls ${helper.unseen} function${helper.unseen === 1 ? "" : "s"} this check `
                      + `could not see into. If one of those reads \`${member}\`, the board wants `
                      + `${routine} --calls--> that function --accesses--> ${target}.`
                    : ""),
              }, rests: verdict.evidence.handed.length === 0
                ? WRITTEN /* every member the routine reads was read and placed */
                : {
                  /*
                   * It hands a value on whole (#388). Where the call that
                   * receives it lands -- `JSON.stringify`, `asdict` -- and
                   * whether the value is the Config are the compiler's to say;
                   * on the pass that had one, `handsWhole` above already asked.
                   */
                  written: true,
                  ask: (referee) => {
                    const found = handsWhole(
                      fromPath, verdict.evidence, member,
                      { file: toPath, source: workspace.read(toFile), language: toLanguage, names: toEnd.symbols },
                      workspace, importCache.configs, referee,
                    );
                    return found
                      ? { does: true, said: `${routine} hands the ${target} whole to \`${found}\`, which may read every field` }
                      : { does: undefined };
                  },
                } });
              continue;
            }
            /*
             * A function it calls reads the member, so the arrow is the right
             * one drawn a level too high. Silent, like `absent` below.
             */
          }
          /*
           * `absent` is silent here. The type has the member and this routine
           * was not seen reading it, and nothing here can say that is a
           * mistake: the body reads a member without a name, reads none at
           * all, is a class, or a function it calls reads the member (#255).
           * A claimed arrow then reaches the gate below and is not verified;
           * a plan takes the ordinary channels as it always did.
           */
        }
      }

      /*
       * A named route is checked as written, and never falls back.
       *
       * `via` says the connection goes this way, through these names. Each
       * consecutive pair is one plain direct check, so depth costs nothing and
       * the report can point at the hop that stopped holding -- which is the
       * one thing no other shape here can say. Falling back to a looser channel
       * on failure would throw away exactly that.
       */
      const via = edge.via;

      /*
       * `@feeds`: does the tail's result actually go into the head?
       *
       * Placed after `needs` and before everything else, because it is the most
       * specific question available about this arrow -- a named flow in a named
       * file -- and the looser channels below can only say "connected somehow".
       * It runs on `built` arrows carrying the claim, and it confirms or it
       * stays quiet; `feeds.ts` says why there is no third option.
       *
       * A `via` route beats it: that is the author naming the path themselves,
       * and a route written down is a sharper claim than a flow discovered.
       */
      /*
       * `planned` is inside this gate rather than outside it, unlike `needs`.
       *
       * The plan-first rule is that the gate releases itself: the moment the code
       * lands, the thing promotes. For a pipeline arrow the code landing *is* the
       * flow existing, and this is the only channel that can see one -- so a
       * planned `@feeds` that stayed outside would sit as a work item forever
       * while the very pipeline it described ran in the repo. Nothing here can
       * accuse anybody, which is what makes that safe: a plan gets the
       * confirmation and none of the counting, because its claim is still a
       * specification until it promotes.
       */
      if (edge.claim === "feeds" && !(via && via.length > 0)) {
        if (!bothNamed) {
          if (claimed) {
            claims.feedsWithheld["not-symbols"] = (claims.feedsWithheld["not-symbols"] ?? 0) + 1;
            unanswered("not-symbols");
          }
        } else {
          /*
           * A class, a struct or an alias at the tail has no result to feed
           * anybody (fill study, 2026-11). `use(Lock())` hands a new `Lock`
           * on, and reading the call `Lock()` as a function's result made
           * "`Lock` feeds `use`" green -- the arrow means `@takes`. Not read,
           * so the kind check below says so where it is licensed to.
           */
          const fromLanguage = languageOf(fromFile);
          const typeTail = fromLanguage !== undefined
            && fromEnd.symbols.every((name) => onlyTypes(workspace.read(fromFile), name, fromLanguage));
          const pool = typeTail ? undefined : feedsCandidates();
          const feeds = typeTail
            ? { verdict: "withheld" as const, why: "not-a-routine" as const }
            : pool === undefined
              ? { verdict: "withheld" as const, why: "nowhere-to-look" as const }
              : checkFeeds(fromEnd, toEnd, pool);
          if (feeds.verdict === "confirmed") {
            if (claimed) claims.feedsConfirmed += 1;
            edgesChecked += 1;
            recordEdge(edge, fromNode, toNode, { kind: "confirmed" });
            continue;
          }
          if (feeds.verdict === "reversed") {
            if (claimed) claims.feedsWithheld.reversed = (claims.feedsWithheld.reversed ?? 0) + 1;
            edgesChecked += 1;
            const { evidence } = feeds;
            const through = evidence.through ? ` through "${evidence.through}"` : "";
            recordEdge(edge, fromNode, toNode, {
              kind: "unconfirmed",
              reason: "feeds-runs-the-other-way",
              detail:
                `this arrow says ${fromNode.label || fromPath} feeds `
                + `${toNode.label || toPath}, and the only flow found runs the other way: `
                + `${evidence.file} line ${evidence.line} passes ${evidence.producer}'s result `
                + `into ${evidence.consumer}${through}. Worth a look at the arrow — and not `
                + `proof, because a flow reaching the other way through a callback or a field `
                + `would not have been found either.`,
            });
            continue;
          }
          /*
           * Nothing found, or nowhere to look. Counted, and then the gate
           * below: a `feeds` arrow between two files that import each other
           * used to be confirmed on that import, which is a fact about the
           * files and not about the flow the arrow draws (#304). A plan still
           * takes the ordinary channels.
           */
          const why = feeds.verdict === "withheld" ? feeds.why : "absent";
          if (claimed) claims.feedsWithheld[why] = (claims.feedsWithheld[why] ?? 0) + 1;
          unanswered(why);
        }
      }

      /*
       * An end that is the wrong kind of thing for its claim (#297).
       *
       * Asked here, once, after every reader above has had its turn: a claim
       * one of them confirmed never reaches this line, so a struct whose name
       * really is written where the claim looks (`run(Config())`) stays green.
       * What does reach it is the arrow every reader withheld on -- and when
       * the end it reads has no result, no body, no fields at all, that
       * refusal was never doubt about the code. The board asks something the
       * code cannot have.
       *
       * Whether an end has the part is read from the grammar's fields
       * (`parts.ts`) and licensed per language and part by `measure:parts`. A
       * plan is never accused, as everywhere else here.
       */
      /*
       * A value at an end is put to the compiler where the text left a doubt
       * (#343), and a question nobody answered is counted: that count is what
       * tells `wouldHelp` a compiler is worth starting for this board. Rust is
       * not asked -- its written type already says whether a value is a
       * function (`couldBeCalled`), and a Rust value with none written is a
       * macro's or a pattern's, which no server here answers for.
       */
      let unsettled = false;
      // Repo-relative, as every question to a referee is (`ClosedBodyReferee`).
      const askAbout = (file: string) => (languageOf(file) === "rust" ? undefined
        : (at: { start: number; end: number }) => {
          const answer = options?.closedBodyReferee?.kindAt?.(file, at);
          if (answer?.callable === undefined) unsettled = true;
          return answer;
        });
      /*
       * Whether a function could be rendered as a component (#363), for the
       * languages that have JSX. Unanswered counts the same way: with no
       * compiler, a `@builds` arrow into a function is left alone and the
       * compiler is worth starting.
       */
      const renderableAbout = (file: string) => {
        const language = languageOf(file);
        return language === "rust" || language === "python" ? undefined
          : (at: { start: number; end: number }) => {
            const answer = options?.closedBodyReferee?.renderableAt?.(file, at);
            if (answer === undefined) unsettled = true;
            return answer;
          };
      };
      const lacking = claimed && edge.claim && bothNamed
        ? lackingEnd(
          edge.claim,
          {
            source: workspace.read(fromFile), language: languageOf(fromFile), symbols: fromEnd.symbols,
            ask: askAbout(fromAnchor), askRenderable: renderableAbout(fromAnchor),
          },
          {
            source: workspace.read(toFile), language: languageOf(toFile), symbols: toEnd.symbols,
            ask: askAbout(toAnchor), askRenderable: renderableAbout(toAnchor),
          },
        )
        : undefined;
      if (!lacking && unsettled) claims.endsUnsettled += 1;
      if (!lacking && besideTheHead) { besideTheHead(); continue; }
      if (lacking && edge.claim) {
        if (tallyOf && tallyBefore) {
          for (const key of Object.keys(tallyOf)) delete tallyOf[key];
          Object.assign(tallyOf, tallyBefore);
        }
        garbledClaims.length = garbledBefore;
        edgesChecked += 1;
        const wasClaimed = baselineGraph?.edges.some(
          (was) => was.from === edge.from && was.to === edge.to && was.claim === edge.claim,
        );
        const fresh = baselineGraph !== undefined && !wasClaimed;
        recordEdge(edge, fromNode, toNode, { kind: "finding", finding: {
          from: fromPath,
          to: toPath,
          fromLabel: fromNode.label,
          toLabel: toNode.label,
          fromRef,
          toRef,
          kind: "end-lacks-part",
          detail: (fresh ? "a claim written this turn is already wrong: " : "")
            + lackingSentence(
              edge.claim,
              lacking,
              { label: oneLine(fromNode.label) || fromPath },
              { label: oneLine(toNode.label) || toPath },
            ),
        }, rests: WRITTEN /* the compiler is asked inside `lackingEnd` (#343), which holds back where it cannot say */ });
        continue;
      }

      if (bothNamed && via && via.length > 0) {
        const language = languageOf(fromFile)!;
        const source = workspace.read(fromFile);
        const broken = chainBreak(source, fromEnd.symbols[0]!, via, toEnd.symbols, language);
        if (broken?.unreadable) {
          notePlannedClaim("no-function-body");
          skipEdge("no-function-body", edge, fromNode, toNode);
          continue;
        }
        edgesChecked += 1;
        /*
         * A broken route and an absent connection are different news.
         *
         * "these are not connected" and "these are connected, but not the way
         * you wrote it down" want different fixes -- redraw the arrow, versus
         * correct the route -- and rendering them the same way invites someone
         * to delete an arrow that was right.
         *
         * Telling them apart needs no deeper search, because the asymmetry is
         * in our favour: finding a path proves a connection, while failing to
         * find one proves nothing. So this only ever *confirms*, at exactly the
         * evidence standard used everywhere else. Searching deeper for the
         * confirmation would bless every broken route as "connected anyway",
         * which is the same whitewash measured at file level, pointed the other
         * way.
         */
        const stillConnected = broken
          && checkSymbolEdge(fromEnd, toEnd, workspace).verdict === "reached";
        recordEdge(
          edge,
          fromNode,
          toNode,
          broken
            ? { kind: "finding", finding: {
                from: fromPath,
                to: toPath,
                fromLabel: fromNode.label,
                toLabel: toNode.label,
                fromRef,
                toRef,
                kind: "broken-chain",
                detail: stillConnected
                  ? `these are still connected, but not by this route: nothing in `
                    + `${broken.at} names ${broken.next}. Correct the route or drop it.`
                  : `the route breaks at ${broken.at}: nothing in it names ${broken.next} `
                    + `— worth a look, not necessarily wrong.`,
              }, rests: WRITTEN }
            : { kind: "confirmed" },
        );
        continue;
      }

      /*
       * A claim is confirmed by its own check, or it is not confirmed (#304).
       *
       * Everything below this line is the check for an arrow that claims
       * nothing: a call chain found in a body, an import either way, a file
       * that imports both ends, a shared route, the code graph. Every one of
       * them only ever confirms, and none of them reads the thing the claim
       * says -- so on a claimed arrow they confirm something nobody checked,
       * and the arrow then renders exactly like one whose claim held.
       *
       * It measured badly rather than theoretically: 43 false claims came back
       * green on `bench:planted`, and a `@needs` arrow between two files where
       * neither imports the other was confirmed because a third file imported
       * both. `@needs` means a direct import. A third file importing both is
       * not evidence of one.
       *
       * Reached only by an arrow every reader above declined on: a claim one
       * of them confirmed continued at its own block, and a claim one of them
       * refuted went red there. A `planned` arrow has `claimed` false and
       * passes straight through, because a plan is promoted by the connection
       * landing rather than by its claim holding.
       */
      if (claimed && edge.claim) {
        edgesChecked += 1;
        recordEdge(edge, fromNode, toNode, {
          kind: "unconfirmed",
          reason: "claim-not-checked",
          detail:
            `this arrow claims @${edge.claim}, and only the @${edge.claim} check can confirm `
            + `it — that check could not answer`
            + (unansweredWhy ? ` (${unansweredWhy})` : "")
            + `, so the arrow is not verified. The two ends may well be connected; whether `
            + `they are connected the way @${edge.claim} says is what nothing here could read.`,
        });
        continue;
      }

      const symbolResult = bothNamed
        ? checkSymbolEdge(fromEnd, toEnd, workspace)
        : { verdict: "unreadable" as const, dataEnds: [] };

      /**
       * The same question, asked again across files (#reach).
       *
       * `checkSymbolEdge` above follows calls as deep as they go and never
       * leaves the file it started in, because `body.ts` looks a callee's
       * name up in the tree it already parsed. Most real chains leave the
       * file on the first hop, and every one of them used to come back
       * `no-call-either-way` -- an amber on a correct arrow, which is the
       * commonest thing this engine says wrongly: 313 of TypeScript's 545
       * reaching pairs, now 93 (docs/reach-measurement.md).
       *
       * Asked only once the one-file search has failed, and only to confirm:
       * `reach.ts` is entitled to say `never` and nothing here reads that
       * verdict yet, for the reason `licence.ts` exists. So the worst this
       * can do is stay quiet exactly as before.
       */
      const reachedAcrossFiles = (): string[] | undefined => {
        if (!bothNamed) return undefined;
        const tail = callSide(fromAnchor, workspace, importCache.configs, options?.closedBodyReferee);
        const head = callSide(toAnchor, workspace, importCache.configs, options?.closedBodyReferee);
        if (!tail || !head) return undefined;
        const walked = reachBetween(
          { ...tail, routine: fromEnd.symbols[0]! },
          { ...head, names: toEnd.symbols },
          { cache: reachCache, ...declarationAsked },
        );
        return walked.verdict === "reached" ? walked.via : undefined;
      };

      let outcome: EdgeOutcome = { kind: "confirmed" };
      if (symbolResult.verdict !== "unreadable") {
        edgesChecked += 1;
        if (symbolResult.verdict === "unreached" && reachedAcrossFiles() !== undefined) {
          recordEdge(edge, fromNode, toNode, { kind: "confirmed" });
          continue;
        }
        if (symbolResult.verdict === "unreached") {
          /*
           * Nothing found -- and which of two sentences that deserves depends
           * on whether the search could have found anything at all.
           *
           * An end anchored at a struct, a static or a field has no body to
           * read, so "nothing calls anything" is a fact about the anchor rather
           * than about the design. That is by far the commonest shape in a
           * language with data types on the board: 11 of the 17 ambers this
           * came from pointed at a Rust struct. Five of those eleven have their
           * evidence in a declaration and are confirmed above (#144); what is
           * left here is the remainder, where the declarations were read too and
           * still name nothing. The reader gets told what to change instead of
           * what is wrong.
           */
          const data = symbolResult.dataEnds;
          outcome = data.length > 0
            ? {
                kind: "unconfirmed",
                reason: "an-end-is-data",
                detail:
                  `${data.join(" and ")} names data rather than something that runs, so there `
                  + `is no body on that side to search. The declarations were read as well — `
                  + `the signature, the field's own type, the enclosing block — and none of `
                  + `them names the other end either. `
                  /*
                   * File level is only an answer when it gives the channels
                   * two files. Both ends in one file is `ends-in-one-file` the
                   * moment the advice is taken (#280).
                   */
                  + (fromFile === toFile
                    ? `Both ends are in ${fromPath}, so anchoring either at the file leaves `
                      + `nothing to check: if the arrow means a use, anchor the data end at the `
                      + `routine that uses it.`
                    : `Anchor that end at file level and the import channels can answer instead.`),
              }
            : {
                kind: "unconfirmed",
                reason: "no-call-either-way",
                detail:
                  `nothing in ${fromEnd.symbols.join(" or ")} names ${toEnd.symbols.join(" or ")}, `
                  + `directly or through a call in the same file, and nothing the other way either.`,
              };
        }
      } else {
        /*
         * Either the ends are not both symbol-anchored, or no body could be
         * read. Fall back to the file-level channels, which need a language
         * somebody measured.
         *
         * The question is the licence's, not a regex's, and the reason is the
         * one `readableSource` gives thirty lines up: this file already routes
         * the direction check, the closure check and the ledger through
         * `licence.ts`, and this was the one call site that never got
         * converted. So a Rust board was told "not TypeScript or JavaScript"
         * about arrows whose two files `deps.ts` can read and `licence.ts` has
         * a number for -- the direction check accepting what the corroboration
         * check refused, on the same board, about the same two files.
         */
        const licensed = licenceFor(fromFile) !== undefined && licenceFor(toFile) !== undefined;
        const placeable = licensed
          && readerCanPlace(fromPath, workspace, importCache.configs)
          && readerCanPlace(toPath, workspace, importCache.configs);
        if (!placeable) {
          // The channels need a measured reader; the code graph does not.
          // graphify parses ~40 grammars, so an arrow between two Ruby or Go
          // files can still be confirmed at file level -- the same fallback a
          // licensed arrow gets from the channels below.
          if (codeGraphConfirms(options?.codeGraph, wholeRef(fromPath), wholeRef(toPath))) {
            edgesChecked += 1;
            recordEdge(edge, fromNode, toNode, { kind: "confirmed" });
            continue;
          }
          const why: EdgeSkipReason = bothNamed
            ? "no-function-body"
            : licensed ? "outside-licence" : "unlicensed-language";
          notePlannedClaim(why);
          skipEdge(why, edge, fromNode, toNode);
          continue;
        }
        if (fromFile === toFile) {
          /*
           * One file at both ends. Every channel below is a question about two
           * files, so here it is one file asked about twice -- and the
           * shared-importer channel answered yes whenever the board showed
           * anything that imports it. Five arrows on the orangutan boards were
           * green on exactly that (#280).
           *
           * Two shapes arrive here. An end anchored at the whole file -- a
           * routine and the file that holds it, or two boxes on one file -- is
           * `ends-in-one-file`, and the words say what would make it
           * checkable. Two named ends mean neither had a body to read, which
           * already has a reason. Both are skips, like `directory-ref`: nothing
           * was read, and an end standing for the whole file may be a
           * deliberate summary.
           */
          const whole = !parseRef(fromRef).symbol || !parseRef(toRef).symbol;
          const why: EdgeSkipReason = whole ? "ends-in-one-file" : "no-function-body";
          notePlannedClaim(why);
          skipEdge(why, edge, fromNode, toNode);
          continue;
        }
        edgesChecked += 1;
        const answer = corroborates(
          fromRef,
          toRef,
          workspace,
          importCache,
          sharedImporterCandidates,
          options?.codeGraph,
        );
        outcome = answer.confirmed
          ? { kind: "confirmed" }
          : { kind: "unconfirmed", reason: "nothing-connects-them", detail: answer.detail };
      }
      recordEdge(edge, fromNode, toNode, outcome);
    }
  }

  /*
   * The other direction: what the code has that the board does not show.
   *
   * This was the open `unrepresented` idea for most of the project's life, and it
   * was stuck on one thing -- without a relevance bar, every file in the repo is
   * drift. The bar here is inherited rather than invented: a candidate has to be
   * imported by a file the board already points at, so relevance was decided by
   * whoever drew the diagram. Cost scales with the diagram, not the repository,
   * and it never searches the tree.
   *
   * A directory ref covers everything beneath it, so one box for `src/engine/`
   * excuses the whole subsystem instead of nominating all of it.
   *
   * Suggestion only, and off unless asked for. Whether a module deserves a box is
   * a judgement about what is worth showing, and a check that nagged about it
   * every turn is one that gets switched off -- taking the quiet, correct
   * missing-file check with it.
   */
  const unrepresented: UnrepresentedFinding[] = [];
  /*
   * A `complete` claim runs this walk whether or not `coverage` was asked for.
   *
   * The gate above exists because nobody asked the engine which modules deserve
   * a box. A claim is somebody asking, so the gate does not apply to it -- but
   * the *suggestions* stay behind the flag either way, which is why the list is
   * only handed to the report when `coverage` was set. Claiming completeness
   * about one directory does not turn on nagging about the rest of the tree.
   */
  const completeAbout = concept ? undefined : graph.complete?.about;
  if ((options?.coverage || completeAbout !== undefined) && !concept) {
    const { onBoard, covered, directories } = boardCoverage(graph, workspace);

    const importers = new Map<string, { file: string; by: Set<string> }>();
    for (const [absolute, relative] of onBoard) {
      // Same reader, same gate: a box over a Rust module has imports worth
      // nominating for a box of their own, and the walk that finds them is the
      // one above. Left on the regex, this pass simply had nothing to say about
      // half the languages the arrow check now reads.
      //
      // The licence alone here, without `readerCanPlace`'s second half. This
      // only ever *nominates* a module for a box, so a file the reader can
      // place only partly yields a shorter list of suggestions and never a
      // claim about anybody's diagram.
      if (!licenceFor(absolute)) continue;
      for (const imported of getImports(absolute, relative, workspace, importCache)) {
        if (covered(imported.abs)) continue;
        // Test files are excluded like they are in the upstream pass. A suite
        // importing four boxes is the suite doing its job, not a module this board
        // forgot to draw. Left in they bury the modules that matter.
        if (TEST_FILE.test(imported.rel)) continue;
        // Import resolution keeps the specifier as joined, so a sibling directory
        // arrives as `src/mcp/../engine/config.ts`. Deduping is by absolute path
        // and so already correct; this is about what a reader is shown.
        const shown = path.normalize(imported.rel).split(path.sep).join("/");
        const entry = importers.get(imported.abs) ?? { file: shown, by: new Set<string>() };
        entry.by.add(relative);
        importers.set(imported.abs, entry);
      }
    }

    // Most-imported first: the module several boxes depend on is the one most
    // likely to be worth drawing, and the reader should not have to sort.
    unrepresented.push(
      ...[...importers.values()]
        .map((entry) => ({ file: entry.file, importedBy: [...entry.by].sort() }))
        .sort((a, b) => b.importedBy.length - a.importedBy.length || a.file.localeCompare(b.file)),
    );

    /*
     * The direction above cannot reach an entry point.
     *
     * It grows the board outward along imports, so it only ever finds things
     * downstream of a box. A CLI, a hook or a test is upstream: it imports the
     * boxes and nothing imports it, so no amount of drawing will make it
     * appear. That is how this repo's own board came to be twelve-for-twelve
     * anchored, clean, and missing the entire reporting half -- measured in
     * `docs/agent-context-brief.md`, which is what prompted this.
     *
     * The relevance bar is unchanged: a candidate still has to import a file a
     * box already points at. Only the search changes, from following edges to
     * enumerating files and keeping the ones with such an edge. That costs a
     * walk, which is why it stays behind `coverage` with everything else here.
     */
    const root = workspace.resolve(".");
    const candidates = root ? sourceFilesUnder(root, workspace) : undefined;
    const entryPoints: UnrepresentedFinding[] = [];
    for (const absolute of candidates ?? []) {
      if (covered(absolute) || importers.has(absolute)) continue;
      const relative = path.relative(root!, absolute).split(path.sep).join("/");
      if (TEST_FILE.test(relative)) continue;
      const reaching = getImports(absolute, relative, workspace, importCache)
        .filter((imported) => onBoard.has(imported.abs))
        .map((imported) => onBoard.get(imported.abs)!);
      if (!reaching.length) continue;
      entryPoints.push({ file: relative, importedBy: [], imports: [...new Set(reaching)].sort() });
    }

    // Ranked like the block above and appended after it: a module several boxes
    // lean on is a likelier omission than one surface that calls in.
    unrepresented.push(
      ...entryPoints.sort(
        (a, b) => b.imports!.length - a.imports!.length || a.file.localeCompare(b.file),
      ),
    );

    /*
     * And the claim, if the board makes one.
     *
     * Everything above is unchanged: same walk, same relevance bar, same
     * exclusions. All this does is narrow the result to a directory somebody
     * named and call what is left a refutation instead of a suggestion. That is
     * the whole of #135 -- the computation was never the hard part, the
     * standing to report it was.
     */
    if (completeAbout !== undefined) {
      claims.complete += 1;
      const scope = completeAbout.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
      const resolved = workspace.resolve(scope);
      const scopeDir = resolved && workspace.stat(resolved) === "directory" ? resolved : undefined;
      const inScope = (file: string) => file === scope || file.startsWith(`${scope}/`);
      const refuse = (detail: string) =>
        findings.push({
          node: "board",
          label: graph.title || "this board",
          ref: scope,
          kind: "incomplete-board",
          provenance: "recorded",
          detail,
        });

      /*
       * A directory, for the same reason `closed` insists on one: a claim about
       * a set with one thing in it is not what anybody means by complete, and
       * reading it as one would turn a completeness claim into a file check.
       */
      if (!scopeDir || !root) {
        refuse(
          `@complete says this board shows every module under ${scope} that it reaches, and `
          + `${scope} is not a directory in this repository. Point it at one, or drop the claim.`,
        );
      } else if (
        directories.some(
          (directory) => scopeDir === directory
            || scopeDir.startsWith(directory.replace(/[\\/]?$/, path.sep)),
        )
      ) {
        /*
         * Unfalsifiable, so refused rather than answered.
         *
         * A directory ref covers everything beneath it, so a box standing for
         * the scope -- or for anything above it -- excuses every module inside
         * from ever being unrepresented. The claim could then only come back
         * green, which is the "guaranteed green" the admission rule in
         * `claim.ts` exists to keep out. Better to say so than to print a
         * verdict that was decided before anything was read.
         */
        refuse(
          `@complete about ${scope} cannot be checked while a box on this board covers that whole `
          + "directory: everything inside it is drawn by that one box, so nothing could ever come "
          + "back missing. Draw the modules separately, or scope the claim to a directory no single "
          + "box stands for.",
        );
      } else {
        const census = fileCensusUnder(scopeDir, workspace);
        /*
         * Three ways this cannot be answered, and all three are said out loud
         * rather than answered green. "Found no missing module" is only the
         * same sentence as "complete" when everything under the scope was
         * actually read.
         */
        if (census === undefined || candidates === undefined) {
          completeUnproven.push({
            about: scope,
            detail: `There is more code under ${scope} than this walk will read in one pass, so `
              + "nothing under it was checked for a box.",
          });
        } else if (census.total === 0) {
          refuse(
            `@complete says this board shows every module under ${scope} that it reaches, and there `
            + "are no files under it. Point the claim at a directory with code in it, or drop it.",
          );
        } else if (census.readable === 0) {
          /*
           * Silent on purpose rather than by accident.
           *
           * The walk is gated on the licence, so under a directory in a language
           * no reader is measured for, this claim would find nothing missing and,
           * left alone, report that as held. Nothing was read, so nothing was
           * proved. #131 widened the gate from TypeScript to every licensed
           * language, so this is now a narrower case than the issue expected --
           * but it is still reachable, and it must not read as a clean bill.
           */
          completeUnproven.push({
            about: scope,
            detail: `${census.total} ${census.total === 1 ? "file" : "files"} under ${scope}, and `
              + "the import reader is not measured for any of their languages, so nothing under it "
              + "was checked for a box.",
          });
        } else {
          undrawn.push(...unrepresented.filter((finding) => inScope(finding.file)));
          if (undrawn.length === 0) {
            claims.completeHeld += 1;
          } else {
            /*
             * One finding per board, not per module -- the shape `closed` uses
             * for breaches, and for the same reason. Twelve undrawn modules
             * under one directory is one incomplete picture, and twelve rows
             * saying so is how a report stops being read. The full list is in
             * `undrawn`, and under `--details`.
             */
            const [first, ...rest] = undrawn;
            const reached = first!.importedBy.length > 0
              ? `${first!.importedBy[0]} imports it`
              : `it imports ${first!.imports?.[0] ?? "code this board draws"}`;
            refuse(
              `@complete says this board shows every module under ${scope} that it reaches. `
              + `${first!.file} has no box and ${reached}`
              + (rest.length > 0
                ? `, and ${rest.length} more ${rest.length === 1 ? "module is" : "modules are"} missing too`
                : "")
              + ". Draw them, or narrow the claim.",
            );
          }
        }
      }
    }
  }

  /*
   * Deleted edges: arrows that were on the committed board and are no longer there,
   * but the code still supports the connection.
   *
   * Only reported when both endpoints still have corroboration against the code.
   * Quiet note, never affects clean or findings. Reuses baseline already read above.
   */
  if (baselineGraph && !concept) {
    const liveEdgeSet = new Set<string>();
    for (const edge of graph.edges) {
      // Key edges by their node ids, not element ids, since regeneration changes element ids
      liveEdgeSet.add(`${edge.from} -> ${edge.to}`);
    }

    const baselineNodeById = new Map<string, typeof baselineGraph.nodes[0]>();
    for (const node of baselineGraph.nodes) {
      baselineNodeById.set(node.id, node);
    }

    // Build shared importer candidates once for all deleted-edge checks
    const sharedImporterCandidates = new Map<string, string>();
    for (const node of baselineGraph.nodes) {
      const nodeRef = node.ref?.trim();
      if (!nodeRef) continue;
      const { path: nodePath } = parseRef(nodeRef);
      const resolved = workspace.resolve(nodePath);
      if (resolved && workspace.stat(resolved) === "file") {
        sharedImporterCandidates.set(resolved, nodePath);
      }
    }
    for (const [file, fileRel] of sharedImporterCandidates) {
      const fileImports = getImports(file, fileRel, workspace, importCache);
      for (const imp of fileImports) {
        if (!sharedImporterCandidates.has(imp.abs)) {
          sharedImporterCandidates.set(imp.abs, imp.rel);
        }
      }
    }

    for (const edge of baselineGraph.edges) {
      const edgeKey = `${edge.from} -> ${edge.to}`;
      /*
       * An arrow turned round is not an arrow deleted.
       *
       * This compares committed keys against live ones, and reversing an arrow
       * changes its key -- so the old direction goes missing and every run after
       * the flip reported the arrow as deleted, forever, until the board was
       * committed. It is exactly wrong: the arrow is still there, still between
       * the same two boxes, and now agreeing with the code. `--accept` is the
       * quickest way to produce one, but dragging an end across on the live
       * board does it too, so the fix belongs here rather than there.
       */
      if (liveEdgeSet.has(`${edge.to} -> ${edge.from}`)) continue;
      // If this edge is not in the working board, check if it should be reported
      if (!liveEdgeSet.has(edgeKey)) {
        const fromNode = baselineNodeById.get(edge.from);
        const toNode = baselineNodeById.get(edge.to);

        // Only report if both endpoints exist, are recorded, and have refs
        if (
          fromNode && toNode
          && fromNode.provenance === "recorded"
          && toNode.provenance === "recorded"
          && fromNode.ref && toNode.ref
          && fromNode.state !== "external"
          && toNode.state !== "external"
        ) {
          const fromRef = fromNode.ref.trim();
          const toRef = toNode.ref.trim();
          const { path: fromPath } = parseRef(fromRef);
          const { path: toPath } = parseRef(toRef);
          const fromFile = workspace.resolve(fromPath);
          const toFile = workspace.resolve(toPath);

          // Both files must exist and be readable by a measured reader. The
          // same gate as the live pass above, because this calls the same
          // corroboration function -- two answers here would mean an arrow
          // could be checkable while drawn and unreadable once deleted.
          if (
            fromFile && toFile
            && readerCanPlace(fromPath, workspace, importCache.configs)
            && readerCanPlace(toPath, workspace, importCache.configs)
          ) {
            const fromStat = workspace.stat(fromFile);
            const toStat = workspace.stat(toFile);

            if (fromStat === "file" && toStat === "file") {
              // Check if the connection still has corroboration in the code
              const supported = corroborates(
                fromRef,
                toRef,
                workspace,
                importCache,
                sharedImporterCandidates,
                options?.codeGraph,
              );

              // Only report if the connection is still supported
              if (supported.confirmed) {
                deletedEdges.push({
                  from: fromPath,
                  to: toPath,
                  fromLabel: fromNode.label,
                  toLabel: toNode.label,
                  detail: `arrow ${fromNode.label || fromPath} → ${toNode.label || toPath} deleted — the code still connects them`,
                });
              }
            }
          }
        }
      }
    }
  }

  /*
   * A word this build does not have, on a board a newer build drew.
   *
   * The claim whitelist is closed and falling off it is loud on purpose, which
   * is right for a typo and wrong for a vocabulary that grew. An older install
   * reported seven valid `@takes` and `@returns` arrows as malformed and set
   * `clean: false` on a diagram with nothing wrong with it (#181) -- and it did
   * that precisely on the release that added the words, when the author had
   * just written them and was looking at the board to see whether they took.
   *
   * The stamp from #134 is what makes the two cases separable. Rewritten here,
   * once, rather than at each of the four places a vocabulary is checked:
   * every one of them can grow, and every one of them has the same excuse.
   */
  const claimsFromTheFuture = boardIsNewer(board.diagramos);
  const reportedGarbled = claimsFromTheFuture
    ? garbledClaims.map((finding) => ({
      ...finding,
      cause: "older-build" as const,
      detail: newerBuildClaimError(
        finding.on === "arrow" ? `@${finding.written}` : finding.written,
        board.diagramos,
      ),
    }))
    : garbledClaims;

  return {
    // `clean` means "nothing has regressed". Work items and promotions are both
    // deliberately excluded: they drive the CLI's exit code, and neither an
    // unbuilt sketch nor good news should fail a build.
    // A garbled claim counts: it is not a disagreement with the code, it is a
    // line on the board that no check can ever read, and leaving it out would
    // let it sit there quietly forever.
    clean: findings.length === 0 && edges.length === 0 && deleted.length === 0
      && reportedGarbled.length === 0,
    findings,
    followed: options?.trail ? followStale(findings, options.trail) : [],
    closedBreaches,
    closedUnproven,
    closedUnusedDoors,
    undrawn,
    completeUnproven,
    /*
     * A suggestion, never part of `clean`: a diagram that omits a module is a
     * choice about what is worth showing, not a broken claim.
     *
     * Withheld unless `coverage` was asked for, even when a `complete` claim has
     * just run the same walk. The claim's answer is in `findings` and `undrawn`;
     * this list is the engine volunteering the rest of the tree, and nobody
     * asked for that by claiming one directory.
     */
    unrepresented: options?.coverage ? unrepresented : [],
    unannotated,
    deleted,
    ...(deletedEdges.length > 0 ? { deletedEdges } : {}),
    workItems,
    promotions,
    checked,
    skipped,
    skippedWhy,
    assertions,
    claims,
    garbledClaims: reportedGarbled,
    excused,
    ...(conceptAnchored ? { conceptAnchored, conceptBoxes } : {}),
    handDrawn,
    concept,
    edges,
    valuesChecked,
    valuesUnread,
    edgesChecked,
    edgesSkipped,
    edgesSkippedWhy,
    unreadEdges,
    ...(anchorableEdges > 0 ? { anchorableEdges } : {}),
    unconfirmedEdges,
    ...pickedNote(picks, callsDrawn),
    gated,
    ...(graph.strayArrows > 0 ? { strayArrows: graph.strayArrows } : {}),
    // Read off the graph rather than recomputed: one answer, so no two channels
    // can ever disagree about whether a board is damaged.
    damage: graph.damage,
    // Unconditional, and unconditionally the whole list: a vocabulary sent only
    // when it is used would tell a stale reader nothing on the one board where
    // nothing is wrong, which is where it matters most.
    vocabulary: [...DRIFT_KINDS, ...EDGE_FINDING_KINDS],
  };
}

/** The run-time picks whose choices the board has not drawn yet, as a report field. */
function pickedNote(
  picks: ReadonlyMap<string, Omit<PickedAtRunTime, "missing">>,
  callsDrawn: ReadonlyMap<string, ReadonlySet<string>>,
): { pickedAtRunTime?: PickedAtRunTime[] } {
  const open = [...picks.values()]
    .map((pick) => ({ ...pick, missing: pick.names.filter((name) => !callsDrawn.get(pick.node)?.has(name)) }))
    .filter((pick) => pick.missing.length > 0);
  return open.length ? { pickedAtRunTime: open } : {};
}

/**
 * Every board in a directory, sorted so output does not depend on readdir
 * order. A project holds any number of diagrams and none of them is "current",
 * so checking means checking all of them.
 *
 * `dir` has no default on purpose. Every caller has to say where it looked, and
 * the only honest answer comes from the project's config -- a default here is
 * how the engine and the model came to disagree about where diagrams live.
 */
export async function findBoards(root: string, dir: string): Promise<string[]> {
  try {
    const entries = await readdir(path.resolve(root, dir));
    return entries
      .filter((entry) => entry.endsWith(".excalidraw"))
      .sort()
      .map((entry) => path.resolve(root, dir, entry));
  } catch {
    return [];
  }
}

/**
 * Never walked: build output, dependencies, and local state.
 *
 * Two callers, one list. Board discovery skips these because none of them hold
 * diagrams; the code watcher (#130) skips them because none of them hold code
 * anybody is writing, and `node_modules` alone would cost more watch handles
 * than the entire rest of a repository put together.
 */
export const NOT_WALKED: ReadonlySet<string> = new Set([
  "node_modules",
  ".git",
  "out",
  "dist",
  "build",
  "vendor",
  "coverage",
  ".diagramos",
  ".next",
  ".venv",
  "target",
]);

/**
 * Boards sitting outside the project's diagram directory.
 *
 * Answers the question a silent check cannot: "you have diagrams, just not where
 * I looked." Only worth asking when the diagram directory turned up nothing,
 * because it reads the whole repository — every directory that is not obviously
 * machinery — and that is far too much work to repeat at the end of every turn.
 *
 * Capped rather than complete. The point is to name enough of them to act on,
 * and a project with two hundred strays has a different problem than a list.
 */
export async function findStrayBoards(
  root: string,
  dir: string,
  limit = 10,
): Promise<{ boards: string[]; more: number }> {
  const skip = path.resolve(root, dir);
  const found: string[] = [];
  let more = 0;

  const walk = async (directory: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      // Unreadable directory: nothing to report and not worth failing over.
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (NOT_WALKED.has(entry.name) || absolute === skip) continue;
        await walk(absolute);
      } else if (entry.name.endsWith(".excalidraw")) {
        if (found.length < limit) found.push(path.relative(root, absolute));
        else more += 1;
      }
    }
  };

  await walk(path.resolve(root));
  return { boards: found, more };
}

function realOrResolved(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

function inside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/**
 * Filesystem-backed workspace rooted at a repository.
 *
 * Refs are strings a model wrote that become filesystem reads, so they are
 * confined the same way board paths are: resolved, then checked again after
 * realpath so a symlink out of the tree cannot be used to probe for files
 * elsewhere. This does not reuse the MCP resolver because the engine stays
 * independent of that layer -- the CLI check has no MCP server at all.
 */
export function createWorkspace(root: string): Workspace {
  const realRoot = realOrResolved(root);
  return {
    resolve(relativePath) {
      if (!relativePath || path.isAbsolute(relativePath)) return undefined;
      const resolved = path.resolve(realRoot, relativePath);
      if (!inside(realRoot, resolved) || !inside(realRoot, realOrResolved(resolved))) {
        return undefined;
      }
      return resolved;
    },
    stat(absolutePath) {
      try {
        return statSync(absolutePath).isDirectory() ? "directory" : "file";
      } catch {
        return "missing";
      }
    },
    read(absolutePath) {
      return readFileSync(absolutePath, "utf8");
    },
    list(absolutePath) {
      try {
        return readdirSync(absolutePath);
      } catch {
        // A directory that cannot be read is empty as far as a check is
        // concerned. Throwing here would fail a whole run over a permission bit.
        return [];
      }
    },
  };
}

/**
 * The findings that are an *address* problem, handed to the follower.
 *
 * Two filters, and both are about not proposing a claim nobody made.
 * `missing-file` and `missing-symbol` are the only kinds where something moved;
 * every other kind is a claim that failed for a reason no new address fixes -- a
 * route that stopped being served, a symbol that is there but undeclared, a glob
 * matching nothing.
 *
 * `inferred` anchors are dropped for the sharper reason. Their ref was *guessed
 * from the label* rather than written by anyone, so re-aiming one is proposing a
 * claim rather than correcting one, and `/update-diagram` already draws that line
 * in the same place.
 */
function followStale(findings: readonly DriftFinding[], trail: Trail): FollowedRef[] {
  const anchors: StaleAnchor[] = [];
  for (const finding of findings) {
    if (finding.provenance !== "recorded") continue;
    if (finding.kind !== "missing-file" && finding.kind !== "missing-symbol") continue;
    const { path: target, symbol } = parseRef(finding.ref);
    if (!target || target.endsWith("/") || target.includes("*")) continue;
    // The raw symbol is what any suggestion is rebuilt from, so an assertion
    // word or a route literal survives the rewrite. Only the bare identifier
    // inside it is something to go looking for.
    let name: string | undefined;
    if (symbol && !routeOf(symbol)) {
      const parsed = parseSymbol(symbol);
      if (!("garbled" in parsed)) name = parsed.symbol;
    }
    anchors.push({
      node: finding.node,
      label: finding.label,
      ref: finding.ref,
      path: target,
      symbol,
      name,
      kind: finding.kind,
    });
  }
  return anchors.length > 0 ? followAnchors(anchors, trail) : [];
}

/**
 * The committed version of one board, read through git.
 *
 * Git is what makes this check need no mute of its own: committing the diagram is
 * the act that says the deletion was deliberate, and it is a thing people already
 * do. Tombstones were the cheaper option and were rejected -- Excalidraw leaves
 * `isDeleted: true` elements behind, but they live forever, so an old deliberate
 * deletion and a fresh accidental one look identical, and exporting from another
 * editor prunes them.
 *
 * Every failure is silence. No git, an untracked board, a board not in HEAD, a
 * baseline that will not parse: all `undefined`. A check that errors on a
 * repository without git would be worse than one that says nothing.
 *
 * The `status` call comes first because it is the common case and the cheap one:
 * an unmodified board cannot contain an uncommitted deletion, so nothing else
 * runs.
 */
export function createGitBaseline(root: string, boardPath: string): BoardBaseline {
  return {
    committed() {
      const relative = path.relative(root, boardPath);
      if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return undefined;
      // git wants forward slashes in a `HEAD:<path>` spec on every platform.
      const spec = relative.split(path.sep).join("/");
      const git = (args: string[]) =>
        execFileSync("git", args, {
          cwd: root,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
          maxBuffer: 32 * 1024 * 1024,
        });
      try {
        if (!git(["status", "--porcelain", "--", spec]).trim()) return undefined;
        const parsed = JSON.parse(git(["show", `HEAD:${spec}`])) as Partial<BoardFile>;
        if (!Array.isArray(parsed.elements)) return undefined;
        return parsed as BoardFile;
      } catch {
        return undefined;
      }
    },
  };
}
