/**
 * Whether one routine calls another.
 *
 * The gap this closes (#189): calling is the single most common thing one piece
 * of code does to another -- 162,051 call relationships across the 3,297-file
 * census in #187, 53.2% of everything the syntax shows and four times the next
 * relation -- and until now an arrow could not say it. The model kept trying
 * anyway: `will call` and `calls` are the two most written pieces of prose on
 * any arrow in the board corpus, in the space where a word should be.
 *
 * ## Why this is harder than every other word here
 *
 * A field list, a signature and a file's imports are all readable inside one
 * file. **A call is not.** `foo()` is a name, and which `foo` it means is a
 * question about bindings that live somewhere else. Every other reader in this
 * directory can finish its job with the text in front of it; this one cannot,
 * and that is the whole of the difficulty.
 *
 * So the reader is two layers, and the second is the one that does the work:
 *
 *   1. **The call sites in a routine.** `parse.ts` already says a call is a
 *      node with a `function` field, and that holds in all four grammars.
 *   2. **What each called name is bound to.** A bare `foo` is the file's own
 *      `foo`, or a `foo` some import brought in, and those are different
 *      functions with one spelling. `bindingsIn` reads the import declarations
 *      and answers which.
 *
 * A call whose name cannot be tied to one file is not evidence of anything, and
 * this file is written so that such a call **raises a doubt** rather than
 * quietly counting as an absence.
 *
 * ## The footing: presence, like `@builds` and never like `@holds`
 *
 * `holds.ts` reads a declaration, so absence there is genuine absence. A
 * function body is not a declaration. A routine that never writes `b()` can
 * still reach `b` through a callback, a trait object, a dispatch table or a
 * decorator -- which is the `feeds` argument, in full, one relation over. So
 * **`absent` is not a finding here and must never become one.**
 *
 * What is available is the verdict `needs.ts` was built for and the one worth
 * having: finding the call running the **other way**, and only the other way,
 * is proof the arrow is backwards. That rests on something found rather than on
 * something missing.
 *
 * ## Every doubt is about a name, not about a body
 *
 * The first version of this raised a doubt on every call it could not resolve,
 * and refused 97% of the corpus: an ordinary body is full of `console.log` and
 * `.map()` and none of them can be resolved to a file, nor need to be.
 *
 * The rule that fixes it is that a doubt is only a doubt **about the name being
 * asked after**. `obj.render()` is unresolvable and irrelevant unless the far
 * box is called `render`; then it is a call that might be the one, and the
 * reader must stay quiet. A call whose name cannot be read at all -- `table[k]()`
 * -- is always a doubt, because the name it hides could be any name.
 *
 * ## The five ways a call escapes a static reader, and what happens to each
 *
 * The list is #189's, and none of them is answered -- each one is a reason to
 * withhold, which is the only honest thing available:
 *
 *   dynamic dispatch       a receiver whose type is not in the text  -> `receiver`
 *   callbacks              the name is passed, never called here     -> nothing to see
 *   `getattr`, `exec`      the body can reach anything at all        -> `dynamic`
 *   re-exports, barrels    the name binds to a file that forwards    -> `elsewhere`
 *   macros                 the call site is generated, not written   -> `macro`
 */
import path from "node:path";

import { providedByLanguage } from "./builtins";
import {
  compiledBodiesOf, compiledBodiesOfImpls, compiledRefutes, ownCallIn, testNamesakes, traitImplsOf, type CompiledBody, type CompiledCrate,
} from "./compiled-calls";
import { declaredShapes } from "./body";
import { declaredBases } from "./conforms";
import { declarationName, escapeName, NAME_END, NAME_START, wholeName } from "./declared";
import { mayAccuse } from "./licence";
import { macroArguments } from "./macro-args";
import { enclosing, lookUp, moduleScope, type Meaning, type Space, type WildcardAnswer } from "./names";
import { declaresMember, holdersIn } from "./overrides";
import { each, incomplete, keywordOf, parametersOf, parseSource, type Language, type Node, type Tree } from "./parse";
import type { StoredFinding } from "./stored";

/**
 * Why no verdict was reached. Every one of these is a reason to stay quiet, and
 * the caller reports the arrow exactly as it would have been reported before
 * anybody claimed anything.
 */
export type CallsWithheld =
  /** No grammar for this language, or the file would not parse at all. */
  | "unreadable"
  /** Nothing in that file declares that name. */
  | "not-declared"
  /** The name is declared and it is not a routine. There is no body to read. */
  | "no-body"
  /**
   * The parse recovered from an error, so what is and is not in this body is a
   * statement about a file we only partly read.
   */
  | "incomplete"
  /**
   * A call whose callee is a value: `table[kind]()`, `handlers[i]()`.
   *
   * The same `computed-call` doubt `deps.ts` names. The name is not in the
   * text, so it could be the one being asked after, and this doubt is raised
   * whatever the question was.
   */
  | "computed"
  /**
   * The body can reach a name that is nowhere in it: `getattr`, `eval`, `exec`.
   *
   * Python's whole hazard, and it is not a hypothetical -- `getattr(handler,
   * name)()` is how a dispatcher is spelled there.
   */
  | "dynamic"
  /** The declaration came out of macro soup, and the call site with it. */
  | "macro"
  /**
   * A call on a receiver whose type the text does not give: `obj.run()`.
   *
   * Raised only when the member is the name being asked after. Dynamic
   * dispatch, in all four grammars, is this.
   */
  | "receiver"
  /**
   * The name is called and nothing in the file says where it came from -- a
   * wildcard import, a global, an ambient declaration.
   */
  | "unbound"
  /**
   * The name is called and the *routine* is what binds it: a parameter, or a
   * value the body set before calling it.
   *
   * Apart from `unbound` because the two send a reader to opposite places
   * (#337). `unbound` says the origin is missing from the text and somebody
   * could go and find it -- a wildcard import leads to a file, a built-in to a
   * table. This says the origin is right there on the line above and is a
   * *value*, so what runs depends on whoever called, and no amount of reading
   * this file settles it. Counting the second as the first put nine sites of
   * one vite middleware into a bucket labelled "wildcard imports to follow".
   */
  | "local-callee"
  /**
   * The name is bound twice over: declared here *and* imported, or imported
   * from two places. Which one the call means is not in the text.
   */
  | "ambiguous"
  /**
   * The name binds to a file that is not the far end, and following the
   * forwarding ran out of road -- a file that could not be opened, a wildcard
   * re-export, a chain longer than the budget.
   *
   * Barrel files and re-exports. The binding is readable and stops short of an
   * answer.
   */
  | "elsewhere"
  /**
   * The name is imported and the specifier resolved to no file in this
   * repository.
   *
   * Usually a package: `from unittest.mock import patch`. Sometimes not -- a
   * monorepo's `@mundane/ui` is inside the repository and resolves to nothing
   * here, and reading that as "definitely not the far end" is how a workspace
   * alias becomes a false accusation. The two are indistinguishable to this
   * reader, so both withhold.
   */
  | "unplaced"
  /**
   * The language has a grammar and no measured licence, so nothing has ever
   * checked how often this reader is wrong about it. Confirming is unaffected;
   * it is the accusation that needs the licence (#198).
   */
  | "unlicensed"
  /**
   * The tail is a type alias, which runs nothing (fill study, 2026-11). Not
   * read: the code around the alias is not its body.
   */
  | "not-a-routine"
  /**
   * An end was written `Type::method`, the plain name confirms, and the
   * owner's own `method` does not (`owner.ts`): another type's namesake
   * answered. Not a red -- the plain reading said yes -- and not a green.
   */
  | "other-owner";

/** Where the call was written, so a report can quote a file and a line. */
export interface CallsEvidence {
  /** The routine that was called. */
  name: string;
  /** The routine the call was written inside. */
  inside: string;
  /** 1-based, in the file the call was written in. */
  line: number;
  /** The call as written, so a verdict that can refute shows what it read. */
  wrote: string;
}

/**
 * Why a `refuted` verdict is entitled to say wrong, in place of the one
 * routine's worth of evidence `backwards` quotes (#233).
 *
 * There is no single call to point at -- the accusation rests on an absence
 * of one across every call the routine makes, which is the opposite shape of
 * evidence from `CallsEvidence`. `sites` is what a report shows in its place:
 * how much was actually checked, so "not among them" reads as a count rather
 * than an assertion.
 */
export interface CallsRefutedEvidence {
  /** The routine whose entire call set was enumerated and found closed. */
  routine: string;
  /** 1-based line the routine opens on. */
  line: number;
  /** Every call the routine makes, checked and placed somewhere else. */
  sites: number;
  /**
   * The calls that came to rest in the head's own file, on something the
   * head cannot be (#430). "None reaching that file" would be false, so the
   * sentence names where they went.
   */
  elsewhere?: Array<{ name: string; line: number }>;
  /**
   * How many of `sites` call through an interface, a trait or an override
   * (#351), each read as running a routine of the name it calls.
   */
  dispatched?: number;
  /**
   * How many of `sites` call a method on a value nothing could type -- no
   * compiler, no declaration (`receiver`) -- each read, like `dispatched`, as
   * running a routine of the name it calls.
   */
  untyped?: number;
  /**
   * How many of `sites` call a value -- a function handed in, a field, a
   * method through an interface -- whose type the TypeScript compiler says
   * cannot hold the head (`typeCannotHold`).
   */
  cannotHold?: number;
  /**
   * Where each of those calls writes its name, in the tail's file: the
   * places a compiler is asked about when one is there (`drift.ts`), so a
   * red that rests on the rule still starts one.
   */
  untypedAt?: Array<{ start: number; end: number }>;
  /**
   * How many of `sites` nobody could place, and that pass arguments the head
   * cannot take (`misfits`): not a call of it, whatever value is called.
   */
  misfit?: number;
  /**
   * How many of `sites` are macro calls of the repository's own whose
   * templates never write the head's name (`macroNeverRuns`).
   */
  inMacros?: number;
  /**
   * Present when the red rests on a call ruled out by what it passes, by a
   * macro's template, or by "making one is not calling it" (`ruledOut`):
   * where each such call writes its name, for those that write one. Like
   * `untypedAt`, the places a compiler is asked about, so the red waits for
   * the compilers instead of standing on the first pass.
   */
  ruledOutAt?: Array<{ start: number; end: number }>;
  /**
   * The head is a value -- a field, a variable, a key -- and the tail never
   * writes its name (`valueNeverNamed`). The wrong-kind check has the first
   * word on such an arrow, where it can say the value cannot be called.
   */
  valueNeverNamed?: true;
  /**
   * The head is a method the language runs without it being written (#384):
   * a Python `__dunder__` an operator or builtin calls, or TypeScript's
   * `toString`, `valueOf`, `toJSON`, `then`. No written call is then no
   * evidence, so the red rests on the compiler saying which method `name`
   * lands on for each value the routine uses (`values`).
   */
  implicit?: {
    name: string;
    values: Array<{ name: string; start: number; end: number }>;
    /**
     * Who may make the unwritten call: absent, the language (#384); `true`,
     * code outside the repository that the routine handed `values` to (#401).
     */
    outside?: true;
  };
}

/**
 * Why a `wrong-routine` verdict is entitled to say wrong (#329).
 *
 * The closed reading of `refuted`, plus the one thing it used to throw away:
 * a call that *does* land in the head's file, at a routine the arrow does not
 * name. That is the strongest position this reader reaches short of refuting
 * -- the call list is closed, and the one call going anywhere near the far
 * end demonstrably goes somewhere else -- and it is more useful than either
 * colour on its own, because the routine it names is the fix.
 */
export interface CallsWrongRoutineEvidence {
  /** The routine whose entire call set was enumerated and found closed. */
  routine: string;
  /** 1-based line the routine opens on. */
  line: number;
  /** Every call the routine makes, checked and placed. */
  sites: number;
  /**
   * The calls that land in the head's file, and what each one reaches there
   * -- the far side's own spelling, never the one written at the call site.
   * Never empty, or this verdict would be `refuted` instead.
   */
  reached: Array<{ name: string; line: number }>;
  /** As `CallsRefutedEvidence.untypedAt`: calls on untyped values read by their names alone. */
  untypedAt?: Array<{ start: number; end: number }>;
  /** As `CallsRefutedEvidence.ruledOutAt`: the closed reading ruled a call out by a test of its own. */
  ruledOutAt?: Array<{ start: number; end: number }>;
  /** As `CallsRefutedEvidence.inMacros`. */
  inMacros?: number;
  /**
   * As `CallsRefutedEvidence.implicit`, for the language's own unwritten
   * calls only: a written call landing on another routine of the head's file
   * says nothing about the `__enter__` a `with` runs beside it.
   */
  implicit?: CallsRefutedEvidence["implicit"];
}

export type CallsVerdict =
  /** The tail calls the routine the arrow points at. */
  | { verdict: "confirmed"; evidence: CallsEvidence }
  /**
   * The call runs the other way, and only the other way: the head calls the
   * tail. The arrow is backwards.
   *
   * `ruledOutAt`: the forward reading met a call that might have been the
   * head and ruled it out (`ruledOut`); where each is written, so the red
   * asks the compilers as a `refuted` resting on the same test does.
   */
  | { verdict: "backwards"; evidence: CallsEvidence; ruledOutAt?: Array<{ start: number; end: number }> }
  /**
   * Every call the tail's routine makes was enumerated, resolved, and none of
   * them reaches the head -- a closed-body absence (#233), licensed
   * separately from `backwards` and resting on a different reader
   * (`callSitesIn`'s tier-2 resolver, docs/claim-vocabulary.md items 12-14).
   * `absent` below is still the answer everywhere this licence does not
   * apply; this is not a replacement for it, only a second way to earn the
   * same "wrong".
   */
  | { verdict: "refuted"; evidence: CallsRefutedEvidence }
  /**
   * Neither end calls the other, as far as the text shows.
   *
   * **Not a finding, and this must stay true.** A callback is invisible here,
   * so this is "no call found", never "no call happens". Reported exactly as an
   * unclaimed arrow is.
   */
  /**
   * The call set was closed, and a call in it lands in the head's file at a
   * routine the arrow does not name (#329). `refuted` with the near miss
   * named: same closed reading, same licence, and a sentence that says what
   * to draw instead of only what is wrong.
   */
  | { verdict: "wrong-routine"; evidence: CallsWrongRoutineEvidence }
  | { verdict: "absent"; notClosed?: CallsNotClosed }
  | { verdict: "withheld"; why: CallsWithheld };

/**
 * Why the closed-body reading could not close, on an arrow that came back
 * `absent` (#324).
 *
 * `absent` has always been two answers wearing one word. One is *the whole
 * call set was read and the head is not in it*, which is `refuted` and is a
 * finding. The other is *the reading stopped somewhere*, which is silence --
 * and until now it was silence about silence: the reason the reading stopped
 * was computed, used to return `undefined`, and thrown away. On the planted
 * boards that left 170 of the 249 missed `@calls` mistakes with no recorded
 * reason of any kind, so nobody could rank what to fix.
 *
 * Carried on the verdict rather than tallied inside this file, because the
 * same distinction is what an arrow needs to say out loud: "no call found" and
 * "we could not finish looking" are different sentences to the person holding
 * the board.
 *
 * `SiteUnresolved` is spliced in whole rather than restated, for the reason
 * given at `SiteUnresolved` itself: a reason this reader can produce and this
 * type cannot name would be a reason nothing could ever report.
 */
export type CallsNotClosed =
  /**
   * The language has no absence licence for `@calls`, so the closed reading
   * was never attempted. Not a fact about this code -- a fact about what has
   * been measured (`licence.ts`, `#231`).
   */
  | "unlicensed"
  /** `callSitesIn` could not read the tail's file at all. */
  | "unreadable"
  /** The tail's file was read and declares no routine by that name. */
  | "routine-not-found"
  /**
   * A call was placed, and placed at a type that is an interface, an abstract
   * class or a bare type parameter -- item 14's caveat
   * (docs/claim-vocabulary.md). The method actually reached at runtime can
   * live on a different class, so the set is enumerable and not conclusive.
   */
  | "abstract-receiver"
  /**
   * A call was placed at a method of a plain class, and a class deriving from
   * it declares that method again (#353). Whenever the value is one of those,
   * the subclass's method is what runs -- so where the call was placed is one
   * of the places it goes, not the only one.
   */
  | "overridden"
  /**
   * A call in the tail's body does land in the head's file, at some routine
   * the arrow does not name.
   *
   * Not a refusal to read and not a mistake: the two readers agree and the
   * call set is genuinely open on this question. Named so it can be told
   * apart from the reasons above, all of which are the reading falling short.
   */
  | "reaches-the-file"
  /**
   * The Rust compiler's own list of the tail's calls (#357) has a call, or a
   * mention, of something named what the head is named. The list names a
   * function and not where it lives -- a call through a trait names no
   * implementation at all -- so a shared name is as far as it can say.
   */
  | "same-name"
  /**
   * The head is a method of a trait the repository does not declare, and
   * the language or a library calls those without the name being written:
   * `a + b` runs `add`, `?` runs `from`, `format!` runs `fmt`, a scope's end
   * runs `drop` (#357). Neither the text nor the compiler's list shows the
   * method, only the machinery.
   */
  | "called-implicitly"
  /**
   * The tail's body names the head without calling it -- `map(double)`,
   * `spawn(worker)` -- so it hands the routine to something that does
   * (#357, and for every language since #359). Every call in the body can
   * be placed and the head is still what runs.
   */
  | "named"
  /**
   * The head is a class with a base, and a call in the tail lands on a
   * routine of some other class (#374). On a value of the head's type that
   * is the head's own inherited method, so the call may be the head's.
   */
  | "inherits"
  /**
   * The head is a class, every call was placed and none is its own, and the
   * tail may still create one (#374): `@builds`' reading of the same body did
   * not close on "creates none" -- the head's name is written in it, a `new
   * C()` could not be followed, or the Rust compiler has no body for it.
   */
  | "may-create"
  /**
   * The head is a type alias (#476), answered as an interface there is. A
   * value of that type may be what the tail calls, under its own name --
   * `handle(1)` with `handle: Handler` -- and a literal may make one, and
   * neither is written under the alias's name. Whatever the alias names: a
   * function type, an object type, a union, a generic, another type.
   */
  | "type-alias"
  /**
   * A call in the tail hands a function to a routine of this repository
   * that calls its own parameter (#484): what runs is the function handed,
   * and what that reaches the tail reaches.
   */
  | "handed-to-a-runner"
  /**
   * A call in the tail is to a name the code sets again elsewhere (#484): a
   * `let` a setter replaces, a global rebound. What runs is decided while
   * the program runs.
   */
  | "set-at-run-time"
  /**
   * The tail is a class or struct (#459) with code it did not write itself:
   * a base outside its own file, or outside the repository; a metaclass; in
   * Rust, a trait of this repository's whose default methods run on it. The
   * reading of its own routines is not the whole of what it runs.
   */
  | "tail-inherits"
  /**
   * The tail is a class or struct (#459) that a decorator, a derive or an
   * attribute macro writes code into, and that code is not in the text.
   */
  | "tail-decorated"
  /**
   * The tail is a class or struct (#459) with code written outside its own
   * declaration: an `impl` of it, or a macro naming it, in another file of
   * the crate; a method set on it from outside (`Dep.go = _go`). Or, in Rust,
   * no list of the crate's files to rule that out.
   */
  | "tail-elsewhere"
  | SiteUnresolved;

/** One end of the question: a file, its text, and what its imports point at. */
export interface CallSide {
  /** Repo-relative, and the identity a binding is compared against. */
  file: string;
  source: string;
  language: Language;
  /**
   * This file's dependencies, already resolved to files by `deps.ts`.
   *
   * Handed in rather than read here, because resolving a specifier to a file is
   * three different problems in three languages and `deps.ts`, `deps-rust.ts`
   * and `deps-python.ts` have each been measured at it. This file's job is the
   * half nothing else does: which specifier a *name* came from.
   */
  imports: Array<{
    specifier: string;
    file?: string;
    /** The specifier names a library: no code of this repository's is behind it (#469, `FileDependency.library`). */
    library?: true;
  }>;
  /**
   * Another file in the same repository, when one can be read.
   *
   * A name is very often imported from a file that does not declare it --
   * `from graphify.extract import extract_objc`, where `extract.py` re-exports
   * what `extractors/objc.py` declares. Without this the reader answered
   * `absent` on 250 calls in one repository that are written in plain sight,
   * and each one of those is half of a false `backwards`.
   *
   * Optional, because a caller holding one file can still get a confirmation
   * out of this reader. Without it a forwarded name withholds.
   */
  open?: (file: string) => { source: string; language: Language; imports: CallSide["imports"] } | undefined;
  /**
   * A receiver's type, from its exact byte range -- tier 1 (`resolution.ts`)
   * or tier 2 (a real checker), when a caller has one. Optional, and consulted
   * in exactly one place: `placeOf`'s three `receiver` dead ends, where the
   * text names a value (`x.foo()`) but not what it is.
   *
   * Three shapes, all narrowing `receiver` and never inventing a new refusal:
   *
   *   `{ kind: "type"; name }`        placed exactly the way a bare name
   *                                   would be -- local, imported, or
   *                                   `unbound` when the name matches
   *                                   neither. The fallback: a resolver that
   *                                   only knows a printed type name and
   *                                   nothing about where it lives.
   *   `{ kind: "declared"; file; concrete }`  the resolver knows *the exact
   *                                   repo-relative file* the type is
   *                                   declared in -- placed there directly,
   *                                   bypassing a name search entirely.
   *                                   Stronger than `type`, and catches what
   *                                   it cannot: `const x = make(); x.run()`
   *                                   binds no name this file ever imports
   *                                   for `x`'s real type, only for `make`,
   *                                   so a name search finds nothing to
   *                                   place even though the compiler already
   *                                   knows exactly where `x`'s type lives.
   *                                   `concrete` is `false` when that type is
   *                                   an interface, an abstract class, or a
   *                                   bare type parameter -- item 14's own
   *                                   caveat (docs/claim-vocabulary.md): the
   *                                   method actually reached at runtime can
   *                                   live on a different class than the one
   *                                   the declared type names, so a closed-body
   *                                   accusation (#233) may not rest on this
   *                                   site even though it is placed.
   *   `{ kind: "external" }`          the resolver knows *where the type is
   *                                   declared* and that place is not this
   *                                   repository (a language builtin, a
   *                                   package in `node_modules`) -- placed
   *                                   immediately, because a call that
   *                                   provably lands outside the repository
   *                                   provably is not any repo routine either.
   *
   * `resolves`/`callsTo`, the direction-and-backwards half of the live
   * per-claim path `drift.ts` uses, never reads this field: wiring a resolver
   * in was additive to the closed-bodies question (#226) and changed nothing
   * about what `@calls` reported then. They read `declarationAt` instead,
   * and only to confirm (#416). `callsBetween`'s closed-body absence
   * check (#233) is the first live caller that does, through `callSitesIn`.
   */
  resolveReceiver?: (at: { start: number; end: number }) => ReceiverResolution | undefined;
  /**
   * "Go to definition" at a call's own name (#351): where the function called
   * there is declared, `"outside"` when that is not in the repository.
   *
   * When a caller hands this in, it replaces `resolveReceiver` as the question
   * a `receiver` dead end is put to. `resolveReceiver` asks what the value on
   * the left of the dot is and then maps that type back to a file itself, and
   * each of those two steps can drop the answer -- a chain, a closure's
   * parameter, `self.field.method()` -- while `Type::make()` has no value on
   * the left to ask about at all. This asks the question the placement is
   * actually for, at the one position every language server answers it.
   *
   * Only `drift.ts`'s `@calls` tail passes it: the closed-body check reads it,
   * and the forward reading reads it to confirm (#416). The walk across
   * files (`reach.ts`) and `@accesses` ask the same question through their own
   * options and are unchanged.
   */
  declarationAt?: (at: { start: number; end: number }) => { file: string; line: number; concrete?: boolean } | "outside" | undefined;
  /**
   * Whether a class deriving from the one named `holder` declares `member`
   * again, anywhere in the repository (#353) -- `overrides.ts`. A call placed
   * at such a method runs the subclass's whenever the value is one, so the
   * closed-body check may not accuse on it.
   *
   * Absent, nobody asked, and a placement stands as it did before this
   * existed. `drift.ts` hands it to every side it builds.
   */
  overridden?: (holder: string, member: string) => boolean;
  /**
   * Whether the repository anywhere writes a routine named `name` so that it
   * can run under another name (#351, `stored.ts`): named as a value, read by
   * a name in a string, renamed by an import, or called from a function with
   * no name of its own. `member`: the routine is a method, which a bare name
   * does not reach.
   *
   * Asked of a call through an interface, a trait or an override, which runs
   * a routine of the name it calls, and of a call on a value nothing could
   * type, which does too: when this says no for every name the head has, that
   * call is not the head. Absent, nobody asked, and such a call keeps the
   * arrow a doubt as it always did. `drift.ts` hands it to `@calls`' tail.
   *
   * `language`: the head's, so that only files that can hold one of its
   * routines are asked (`stored.ts`).
   */
  runsUnderAnotherName?: (name: string, member: boolean, language: Language) => boolean;
  /**
   * The findings behind `runsUnderAnotherName`, one per place the repository
   * writes the routine so that it can run under another name (`stored.ts`).
   *
   * Read where one answer is not enough: a call is tested against each
   * function with no name that calls the head (`wrapped`), a decorated head
   * may have any shape, and an import that renames a value is the same value
   * (`ruledOut`, `valueNeverNamed`). Absent, nobody asked, and none of those
   * tests speaks. `drift.ts` hands both to `@calls`' tail, from one index.
   */
  storedFindings?: (name: string, member: boolean, language: Language) => readonly StoredFinding[];
  /**
   * Whether the value called at this range of this file could be the head,
   * on the TypeScript compiler's word (calls research 2026-11, step 2):
   * `false` only when none of the head's declarations in `head.file` fits the
   * called value's type. `head.at` asks about a function with no name instead,
   * by its range. `undefined` wherever the types cannot say. `drift.ts` hands
   * it to `@calls`' tail when a compiler is on hand.
   */
  calleeCanHold?: (at: { start: number; end: number }, head: { file: string; names: readonly string[]; at?: { start: number; end: number } }) => boolean | undefined;
  /**
   * Whether one of `names`, written as a value on this 1-based line of
   * `file`, is handed to a type that forgets what it is or is cast: then the
   * called value's type says nothing about whether it holds the head.
   */
  forgetsShape?: (file: string, line: number, names: readonly string[]) => boolean | undefined;
  /**
   * The crate the Rust compiler built this file into, when it has (#357) --
   * every body after macro expansion, with every call it makes.
   *
   * Consulted only where the text reading of a Rust tail stopped short: a
   * call inside a macro, a receiver nothing could type. There the compiler's
   * list is read instead (`compiled-calls.ts`), and only after every call
   * the text *did* see is found in it. Absent, or answering `undefined`,
   * and the text reading stands exactly as before.
   *
   * `drift.ts` hands it to the tail of a `@calls` arrow; `referee-live.ts`
   * builds what it answers from.
   */
  compiled?: () => CompiledCrate | undefined;
  /**
   * Every `.rs` file of the Cargo package this file is in (#459), when the
   * workspace can list them: a superset of the crate's modules. A struct's
   * code is its `impl` blocks, which may be in any of them, so a reading
   * that accuses a struct of calling nothing has to have looked in each.
   * rustc's own list (`compiled`) is preferred where there is one.
   */
  packageFiles?: () => string[] | undefined;
}

/** What `resolveReceiver` may answer with. See `CallSide.resolveReceiver`'s doc. */
export type ReceiverResolution =
  | { kind: "type"; name: string }
  | { kind: "declared"; file: string; concrete: boolean }
  | { kind: "external" };

/* ------------------------------------------------------------------ bindings */

/** What one name in a file is bound to. */
interface Binding {
  /** The import specifier it came from, spelled as the language writes it. */
  specifier: string;
  /** True when the name stands for a module rather than for a routine. */
  namespace: boolean;
  /**
   * The name the *other side* declares it under, when the text says (#329).
   *
   * `import { render as r }` binds `r` here and names `render` there, and all
   * four grammars write that shape the same way: a name, and an alias it is
   * bound as. Until this field existed the alias was recorded and the name
   * thrown away, so a call written `r()` could be placed in the right file
   * and never matched against the routine it actually reaches.
   *
   * `undefined` is "the text does not say", which is not the same as the
   * bound name. A default import -- `import anything from "./b"` -- names the
   * far side nothing at all, and filling that gap in with the local spelling
   * would be an invention of exactly the kind a verdict must not rest on.
   */
  name?: string;
}

export interface Bindings {
  /** Names this file brought in, and where from. */
  imported: Map<string, Binding>;
  /** Names declared in this file's own text. */
  local: Set<string>;
  /** Names bound more than once, where the text does not say which wins. */
  ambiguous: Set<string>;
  /**
   * The part of `ambiguous` that is two imports of one name from two places
   * (#468). The rest -- an import beside a declaration somewhere in the file
   * -- is a question of scope, and `names.ts` answers it at the spot.
   */
  importedTwice: Set<string>;
  /**
   * Imports of a name the file also declares somewhere, which `imported`
   * leaves out (#468). `pub mod serve;` beside `pub use self::serve::serve;`
   * in axum's `lib.rs` is two namespaces, and a re-export followed through
   * that file has to go on to `serve/mod.rs` rather than stop there.
   */
  shadowed: Map<string, Binding>;
  /**
   * Names this file passes on without binding: `export { x } from "./y"`.
   *
   * Not a binding -- nothing in this file can call `x` -- so it is kept apart
   * from `imported`. It is the only thing that makes a barrel file followable.
   */
  forwarded: Map<string, Binding>;
  /**
   * True when the file brings in or passes on names nothing can enumerate:
   * `from x import *`, `export * from "./y"`, `use crate::a::*`.
   *
   * A file like this can never answer "the name did not come from here", so
   * following through it stops rather than concluding.
   */
  wildcard: boolean;
  /**
   * The specifiers those wildcards name -- `"./general"` in `export * from
   * "./general"`.
   *
   * The names a wildcard brings in cannot be listed. The *places* it brings
   * them from can, and they are written down right there. Recording them is
   * what makes a barrel file followable: `@vue/shared` resolves to
   * `packages/shared/src/index.ts`, which declares nothing and re-exports
   * seven modules, so `toRawType` used to come back `elsewhere` and every
   * cross-package chain in that repository died at the barrel -- 20 of one
   * corpus's arrows, and the commonest single reason the walk in `reach.ts`
   * could not follow a real path.
   *
   * Followed only to a **unique** answer. A name two of the wildcard's
   * targets declare, or a target that could not be read, is a doubt exactly
   * as it was before; see `throughWildcards`.
   */
  reExported: string[];
}

/** The separators a module path is written with, in the four grammars. */
const PATH_STEP = ["::", ".", "/"];

/** Whether `outer` names `inner` or a module above it. */
function pathCovers(outer: string, inner: string): boolean {
  if (outer === inner) return true;
  return PATH_STEP.some((step) => inner.startsWith(outer + step));
}

/**
 * The last segment of a dotted or scoped path, which is the name it binds.
 *
 * `import a.b` binds `a`, not `b` -- Python's one exception, handled by its own
 * caller rather than here.
 */
function lastSegment(path: string): string {
  return path.split(/::|\./).pop() ?? path;
}

function bind(into: Bindings, name: string, binding: Binding): void {
  /*
   * Declared somewhere in the file as well: ambiguous to a reader of the
   * whole file, and kept in `shadowed` for one that looks at scopes (#468).
   */
  if (into.local.has(name)) { into.ambiguous.add(name); if (!into.shadowed.has(name)) into.shadowed.set(name, binding); return; }
  const already = into.imported.get(name);
  if (already && already.specifier !== binding.specifier) { into.ambiguous.add(name); into.importedTwice.add(name); return; }
  into.imported.set(name, binding);
}

/**
 * The two names in a renaming import: what it is called there, what it is
 * bound as here (#329).
 *
 * Every grammar this reader handles spells a rename with the same two fields.
 * TypeScript's `import_specifier` and `export_specifier`, Python's
 * `aliased_import` and Rust's `use_as_clause` all carry a `name` (or `path`,
 * which is a name with a module in front of it) and an `alias`, and the only
 * difference between them is which of those two field names the grammar
 * chose. Read as fields rather than as a list of node types, per
 * docs/reading-a-grammar.md -- a hand-written list of node names is how the
 * same mistake got made four times in one sitting, and a rename is one idea
 * in four languages rather than four ideas.
 *
 * `bound` is the name in this file's scope and is what a call writes.
 * `declared` is the name at the far end, and is `undefined` where the text
 * does not give one.
 */
function renamedBy(node: Node): { bound: string; declared?: string } | undefined {
  const there = node.childForFieldName("name") ?? node.childForFieldName("path");
  const here = node.childForFieldName("alias") ?? there;
  if (!here) return undefined;
  return { bound: here.text, declared: there ? lastSegment(there.text) : undefined };
}

/** Direct children of a node, which no grammar exposes as an array. */
function children(node: Node): Node[] {
  const out: Node[] = [];
  for (let index = 0; index < node.childCount; index += 1) {
    const child = node.child(index);
    if (child) out.push(child);
  }
  return out;
}

/**
 * TypeScript, JavaScript and TSX: everything hangs off `import_clause`.
 *
 * `export { x } from "./y"` is deliberately not read. It binds nothing in this
 * file -- it forwards -- and reading it as a binding is how a barrel file would
 * have started answering questions about names it only passes through.
 */
function bindTypeScript(root: Node, into: Bindings): void {
  each(root, (node) => {
    const isImport = node.type === "import_statement";
    if (!isImport && node.type !== "export_statement") return;
    const from = node.childForFieldName("source");
    if (!from) return;
    const specifier = from.text.slice(1, -1);
    /*
     * `export { x } from "./y"` binds nothing here -- no code in this file can
     * call `x` -- so it goes in `forwarded`, which is the map that makes a
     * barrel file followable and the reason this branch exists at all.
     */
    const into_ = isImport ? into.imported : into.forwarded;
    const record = (bound: string, namespace: boolean, declared?: string) => {
      if (isImport) bind(into, bound, { specifier, namespace, name: declared });
      else into_.set(bound, { specifier, namespace, name: declared });
    };

    for (const part of children(node)) {
      if (part.type === "export_clause" || part.type === "named_imports") {
        for (const one of children(part)) {
          if (one.type !== "export_specifier" && one.type !== "import_specifier") continue;
          const renamed = renamedBy(one);
          if (renamed) record(renamed.bound, false, renamed.declared);
        }
        continue;
      }
      if (part.type === "*") {
        into.wildcard = true;
        // `export * from "./y"`. An `import *` is a `namespace_import` below
        // and binds a name, so this branch is only ever the re-export.
        if (!isImport) into.reExported.push(specifier);
        continue;
      }
      if (part.type !== "import_clause") continue;
      for (const clause of children(part)) {
        if (clause.type === "identifier") {
          /*
           * `import def from "./y"`. The far side declares this under whatever
           * name it likes, or under none at all (`export default function
           * () {}`), and this spelling is the importer's own choice -- so the
           * declared name is left unsaid rather than guessed at.
           */
          record(clause.text, false);
        } else if (clause.type === "namespace_import") {
          // `import * as ns from "./y"`: the alias renames the *module*, and a
          // member reached through it keeps its own name, so there is no
          // routine name for this binding to carry.
          const name = children(clause).find((child) => child.type === "identifier");
          if (name) record(name.text, true);
        } else if (clause.type === "named_imports") {
          for (const one of children(clause)) {
            if (one.type !== "import_specifier") continue;
            const renamed = renamedBy(one);
            if (renamed) record(renamed.bound, false, renamed.declared);
          }
        }
      }
    }
  });
}

/**
 * Python, where the same keyword binds two different kinds of thing.
 *
 * `from x import foo` binds the routine `foo` and the specifier is `x.foo`,
 * which is exactly the shape `deps-python.ts` records for it. `import a.b`
 * binds the *module* `a` -- the first segment, not the last -- and `a.b.go()`
 * reaches through it.
 *
 * `from x import *` binds names this reader cannot enumerate. Nothing is
 * recorded, and every name it brought in comes out `unbound`, which is the
 * correct answer rather than a gap.
 */
function bindPython(root: Node, into: Bindings): void {
  each(root, (node) => {
    if (node.type === "import_from_statement") {
      const moduleNode = node.childForFieldName("module_name");
      if (!moduleNode) return;
      const module = moduleNode.text;
      for (const part of children(node)) {
        if (part.id === moduleNode.id) continue;
        if (part.type === "dotted_name") {
          bind(into, lastSegment(part.text), {
            specifier: `${module}.${part.text}`, namespace: false, name: lastSegment(part.text),
          });
        } else if (part.type === "aliased_import") {
          const name = part.childForFieldName("name");
          const renamed = renamedBy(part);
          if (name && renamed) {
            bind(into, renamed.bound, {
              specifier: `${module}.${name.text}`, namespace: false, name: renamed.declared,
            });
          }
        } else if (part.type === "wildcard_import") {
          into.wildcard = true;
          into.reExported.push(module);
        }
      }
      return;
    }
    if (node.type !== "import_statement") return;
    for (const part of children(node)) {
      if (part.type === "dotted_name") {
        // `import a.b` puts `a` in scope, and only `a`.
        const head = part.text.split(".")[0]!;
        bind(into, head, { specifier: head, namespace: true });
      } else if (part.type === "aliased_import") {
        // `import a.b as m`: the alias renames the module, and `m.go()` calls
        // whatever `go` that module declares -- so this binding carries no
        // routine name, exactly as a TypeScript namespace import does not.
        const name = part.childForFieldName("name");
        const alias = part.childForFieldName("alias");
        if (name && alias) bind(into, alias.text, { specifier: name.text, namespace: true });
      }
    }
  });
}

/**
 * Rust, where one `use` can bind a dozen names and the tree is nested.
 *
 * `use crate::a::{b, c as d}` is a `scoped_use_list`, and every leaf under it is
 * a separate binding whose specifier is the full path -- which is what
 * `deps-rust.ts` records and what `pathCovers` then matches against.
 *
 * A `use ...::*` binds names nothing can list, exactly as Python's does, and is
 * left out for the same reason.
 */
function bindRust(root: Node, into: Bindings): void {
  const walk = (node: Node, prefix: string): void => {
    switch (node.type) {
      case "scoped_use_list": {
        const path = node.childForFieldName("path");
        const list = node.childForFieldName("list");
        const under = path ? (prefix ? `${prefix}::${path.text}` : path.text) : prefix;
        if (list) for (const one of children(list)) walk(one, under);
        return;
      }
      case "use_list": {
        for (const one of children(node)) walk(one, prefix);
        return;
      }
      case "use_as_clause": {
        const path = node.childForFieldName("path");
        const renamed = renamedBy(node);
        if (!path || !renamed) return;
        const full = prefix ? `${prefix}::${path.text}` : path.text;
        bind(into, renamed.bound, { specifier: full, namespace: false, name: renamed.declared });
        return;
      }
      case "use_wildcard": {
        // The names are not enumerable; the module they come from is, and it
        // is written right here. See `Bindings.reExported`.
        into.wildcard = true;
        const path = node.childForFieldName("path") ?? node.child(0);
        const under = path && path.type !== "*" ? path.text : "";
        const full = prefix && under ? `${prefix}::${under}` : prefix || under;
        if (full) into.reExported.push(full);
        return;
      }
      case "scoped_identifier":
      case "identifier":
      case "crate":
      case "self":
      case "super": {
        const full = prefix ? `${prefix}::${node.text}` : node.text;
        const name = lastSegment(full);
        if (name) bind(into, name, { specifier: full, namespace: false, name });
        return;
      }
      default:
    }
  };

  each(root, (node) => {
    if (node.type !== "use_declaration") return;
    const argument = node.childForFieldName("argument");
    if (argument) walk(argument, "");
  });
}

/**
 * Statements that bring a name in from somewhere else rather than declaring it.
 *
 * Pruned rather than filtered, because an import *looks* exactly like a
 * declaration to the rule `parse.ts` states -- `import { foo }` is a node with a
 * `name` field, and so is `use crate::a::foo`. The first version of this counted
 * every imported name as locally declared, which made every import in every
 * TypeScript file ambiguous with itself: 217 refusals in `ts` and 156 in `tsx`,
 * and **zero** cross-file calls confirmed in either. The whole word looked
 * impossible in TypeScript and the cause was one missing exclusion.
 */
const BRINGS_IN = /^(import_statement|import_from_statement|use_declaration|future_import_statement)$/;

/**
 * Node types that declare a name, as opposed to merely carrying one.
 *
 * Needed for the same reason `BRINGS_IN` is. `f(name=1)` in Python is a
 * `keyword_argument` with a `name` field, and a parameter with a default is a
 * `default_parameter` with one -- neither declares anything a call could reach,
 * and both would make an ordinary import ambiguous with an argument label.
 */
const DECLARES = /(_declaration|_definition|_declarator|_item)$/;

/**
 * Declarations a bare call could never reach: the members of a type.
 *
 * `interface EmailPreviewProps { registerRef: ... }` declares a name, and
 * nothing in that file can call it -- it is the shape of somebody else's
 * argument. Counting it made a call to an imported `registerRef` read as a call
 * to "this file's own", which is a definite no rather than a doubt, and the
 * reader answered `absent` on a call written three lines below the interface.
 *
 * A method is left in. It is reached through `self` or `this`, and that branch
 * asks a different question.
 */
const NOT_REACHABLE =
  /^(property_signature|method_signature|call_signature|construct_signature|abstract_method_signature|public_field_definition|field_definition|field_declaration|enum_variant)$/;

/** Names this file declares itself, at any depth, imports excluded. */
function declaredNames(node: Node, into: Set<string>): void {
  if (BRINGS_IN.test(node.type)) return;
  if (DECLARES.test(node.type) && !NOT_REACHABLE.test(node.type)) {
    const name = node.childForFieldName("name")
      ?? (node.type === "impl_item" ? node.childForFieldName("type") : undefined);
    if (name && name.childCount === 0) into.add(name.text);
  }
  for (let index = 0; index < node.childCount; index += 1) {
    const child = node.child(index);
    if (child) declaredNames(child, into);
  }
}

const BINDINGS_LIMIT = 512;
/**
 * What a file binds, remembered across the questions asked about it.
 *
 * Nothing here has a shelf life: the key is the file's whole text, so an edited
 * file is a different question and a stale answer cannot be returned. What it
 * buys is that the answer is a fact about a *file* while the caller asks it once
 * per *call site*. `measure:calls` asked this 19,320 times about 775 files --
 * every one of those a full walk of the tree, and every node on that walk a
 * crossing into WebAssembly and back.
 *
 * Bounded and holding only strings. `parseSource` has to keep its own cache
 * small because a tree is WebAssembly memory that only `delete()` returns; this
 * one holds names, so it can afford to remember more files than that.
 */
const bindings_ = new Map<string, Bindings | undefined>();

/**
 * What every name in a file is bound to.
 *
 * Exported because the measurement drives it directly: the binding half is
 * where a call reader goes wrong, and a number about the whole verdict would
 * not say which layer produced it.
 */
export function bindingsIn(source: string, language: Language): Bindings | undefined {
  const remembered = `${language}:${source}`;
  if (bindings_.has(remembered)) {
    const cached = bindings_.get(remembered);
    bindings_.delete(remembered);
    bindings_.set(remembered, cached);
    return cached;
  }
  const found = readBindings(source, language);
  bindings_.set(remembered, found);
  if (bindings_.size > BINDINGS_LIMIT) {
    const oldest = bindings_.keys().next();
    if (!oldest.done) bindings_.delete(oldest.value);
  }
  return found;
}

function readBindings(source: string, language: Language): Bindings | undefined {
  const tree = parseSource(source, language);
  if (!tree) return undefined;
  const bindings: Bindings = {
    imported: new Map(), local: new Set(), ambiguous: new Set(), importedTwice: new Set(), shadowed: new Map(),
    forwarded: new Map(), wildcard: false, reExported: [],
  };
  declaredNames(tree.rootNode, bindings.local);
  if (language === "python") bindPython(tree.rootNode, bindings);
  else if (language === "rust") bindRust(tree.rootNode, bindings);
  else bindTypeScript(tree.rootNode, bindings);
  // A name that is both declared here and imported was bound twice; `bind`
  // catches the orders it sees, and this catches the one it cannot.
  for (const name of bindings.imported.keys()) {
    if (bindings.local.has(name)) bindings.ambiguous.add(name);
  }
  return bindings;
}

/* --------------------------------------------------------------- call sites */

/** How a call names the thing it calls. */
type Callee =
  /**
   * `foo()` -- a bare name in this file's scope. `nameAt` is where `foo` is
   * written, for a checker to be asked "go to definition" there (#255).
   */
  | { kind: "bare"; name: string; nameAt: { start: number; end: number } }
  /** `self.foo()`, `this.foo()` -- a member of the thing the routine belongs to. */
  | { kind: "own"; name: string; nameAt: { start: number; end: number } }
  /**
   * `ns.foo()`, `Type::foo()` -- a member of something else that is named.
   * `at` is the receiver expression's own byte range as written -- `ns` in
   * `ns.foo()` -- present whenever `through` is, empty string included: a
   * complex receiver (`make().run()`) has no name to place but still has an
   * expression a real type checker could be asked about.
   */
  | {
      kind: "through"; through: string; name: string; at: { start: number; end: number };
      /**
       * The *method* name's own byte range -- `foo` in `x.foo()`, not `x`.
       * Exists so a referee can ask a real checker what `x.foo` itself
       * resolves to (`getSymbolAtLocation` on the member, the way a "go to
       * definition" would), independently of how `resolveReceiver` derived
       * a placement from `x`'s type alone. Two different questions: `x`'s
       * type names a class, and the method actually reached could still live
       * on a different one an interface merges in or a subclass overrides --
       * `at` cannot see that, and this is the range that lets something else
       * check it.
       */
      memberAt: { start: number; end: number };
      /**
       * JavaScript's `x.call(...)` or `x.apply(...)` where nothing says
       * whether `x` is a function, which then runs whatever `x` holds (#470):
       * a doubt about every name, as `dynamic` is. `receiver` while what `x`
       * is waits on a compiler, which is the doubt a live check starts one
       * for; `dynamic` when `x` is computed. Set by `valueCalled`, never by
       * the name alone.
       */
      runs?: "receiver" | "dynamic";
    }
  /** `table[k]()` -- the name is not in the text. */
  | { kind: "computed" };

/** The receivers that mean "the thing this routine is part of". */
const OWN = new Set(["self", "this"]);

/** A name a reader would recognise, wherever a grammar puts one. */
const NAME_LEAF = /identifier$|^field_identifier$|^property_identifier$/;

/**
 * What a call calls, read off the node that makes the call. A call carries
 * `arguments`; Rust's `object_drop::<E>` has a `function` field too and no
 * arguments, because it is a function named as a value -- stored in anyhow's
 * vtable, not run. Read as a call it was a site rustc's list rightly lacks,
 * and the list was thrown away as untrusted (#366).
 */
function calleeOf(node: Node): Callee | undefined {
  let called = node.childForFieldName("arguments") ? node.childForFieldName("function") : undefined;
  // `super(...)` runs the class its own class extends: `constructedBy` reads it (#470).
  if (called?.type === "super") return undefined;
  /*
   * `await g<T>()` is a call of `g` whose result is awaited, and TypeScript's
   * grammar hands it back as a call of `await g` -- 153 calls in the #467
   * census, every one of them read as computed. An `await` written as the
   * callee itself is only ever that misreading: a call of an awaited value is
   * written `(await g)()`, and the parentheses keep that one computed.
   */
  if (called?.type === "await_expression") called = firstNamed(called) ?? called;
  /*
   * A function written and called on the spot -- `((t) => ..)(x)`,
   * `(function* (d) { .. })(x)`, `(lambda y: ..)(x)`, `(|y| ..)(x)` -- runs
   * the body written right there (#460), and that body's calls are already
   * read as the routine's own. Read as a call of a value, it stopped the
   * body as though it could run anything: drizzle's `buildSelectQuery`, zx's
   * `retry`.
   */
  if (called && writtenOnTheSpot(unwrapped(called))) return undefined;
  const callee = called ?? node.childForFieldName("macro");
  return callee ? calleeOfNode(callee) : undefined;
}

/** Whether a node is a function written out where it stands: an arrow, a function expression, a lambda, a closure. */
function writtenOnTheSpot(node: Node): boolean {
  return node.childForFieldName("body") !== null && (parametersOf(node) !== null || node.type === "lambda");
}

/** A node's first named child that is not a comment. */
function firstNamed(node: Node): Node | undefined {
  for (let at = 0; at < node.childCount; at += 1) {
    const child = node.child(at);
    if (child?.isNamed && !/comment/.test(child.type)) return child;
  }
  return undefined;
}

/**
 * The callee with what only the type checker reads taken off (#470):
 * parentheses and `<T>` written on a name -- `(f)(x)` and `(g<T>)(x)` call
 * what is inside them.
 *
 * Two things in parentheses are a value and not a name, and stay computed:
 * an awaited value, `(await g)()`, and a Rust field, `(self.f)(x)`, which
 * runs the function stored there where `self.f(x)` would run a method.
 *
 * TypeScript's `!` stays computed too. `this.cb!(x)` is almost always an
 * optional field holding a function, which runs whatever was stored there,
 * and read as `this.cb(x)` it would close a body around a call nobody can
 * place.
 */
function unwrapped(callee: Node): Node {
  let at = callee;
  for (let depth = 0; depth < 8; depth += 1) {
    if (!/^(parenthesized_expression|instantiation_expression)$/.test(at.type)) return at;
    const inner = firstNamed(at);
    if (!inner || inner.type === "await_expression" || inner.type === "await" || inner.type === "field_expression") return at;
    at = inner;
  }
  return at;
}

/**
 * The thing `new X()` makes, read as though it were a callee (#328).
 *
 * `@calls` does not confirm from a construction -- `@builds` is the word for
 * that, and the two stay separate. But the compiler's own call list does
 * count one, and a closed reading that leaves it out will refute an arrow
 * drawn onto the class being constructed. TanStack's `mutationCache.build`
 * does one interesting thing, `new Mutation(...)`, and the first check able
 * to close that body accused a correct board of not reaching `mutation.ts`.
 *
 * So a construction is a site the closed reading has to place, and nothing
 * else: it is read only by `callSitesIn`, which means it can stop a
 * refutation and can never start one.
 */
function constructedBy(node: Node): Callee | undefined {
  /*
   * `super(...)` in a constructor runs the constructor of the class this one
   * extends, the way `new Base(...)` does, and is read the same way (#470):
   * 557 TypeScript calls in the #467 census were computed for want of it.
   * The class is the one the call is written in, which is not always the
   * holder of the routine being read: a function that declares a class reads
   * that class's constructor as part of its own body.
   */
  if (node.type === "call_expression" && node.childForFieldName("function")?.type === "super") {
    const base = basesOfSuper(node.tree).get(node.id);
    return base ? calleeOfNode(base) : { kind: "computed" };
  }
  if (node.type !== "new_expression") return undefined;
  const made = node.childForFieldName("constructor");
  return made ? calleeOfNode(made) : { kind: "computed" };
}

const superBases = new WeakMap<Tree, Map<number, Node>>();

/**
 * Every `super(...)` call in a file, by node id, to what its class's
 * `extends` clause names: `Base` in `class C extends Base<T>`. A call in a
 * class nested in another belongs to the inner one; a class with no
 * `extends` names nothing.
 */
function basesOfSuper(tree: Tree): Map<number, Node> {
  const known = superBases.get(tree);
  if (known) return known;
  const found = new Map<number, Node>();
  const visit = (node: Node, base: Node | undefined): void => {
    let here = base;
    if (node.childForFieldName("body")?.type === "class_body") {
      here = undefined;
      for (const heritage of children(node)) {
        if (heritage.type !== "class_heritage") continue;
        for (const clause of children(heritage)) {
          if (clause.type === "extends_clause") here = clause.childForFieldName("value") ?? undefined;
        }
      }
    }
    if (here && node.type === "call_expression" && node.childForFieldName("function")?.type === "super") found.set(node.id, here);
    for (const child of children(node)) visit(child, here);
  };
  visit(tree.rootNode, undefined);
  superBases.set(tree, found);
  return found;
}

/** The two grammar nodes a JSX tag that renders something is spelt with; a closing tag renders nothing. */
export const JSX_TAG = /^(jsx_opening_element|jsx_self_closing_element)$/;

/**
 * The component a JSX tag renders, read as though it were a callee (#402).
 *
 * `<Widget />` runs `Widget` as surely as `Widget()` does, and the closed
 * reading never counted it: a routine that only renders `<M />` read as one
 * that makes no calls at all, so every arrow out of it was refuted. A
 * lowercase name is a host element -- `<div>` compiles to the string
 * `"div"`, which runs nothing -- and a fragment names nothing.
 */
function renderedBy(node: Node): Callee | undefined {
  if (!JSX_TAG.test(node.type)) return undefined;
  const name = node.childForFieldName("name");
  if (!name || (name.childCount === 0 && !/^[A-Z_$]/.test(name.text))) return undefined;
  return calleeOfNode(name);
}

/**
 * Where the name a node calls is written -- `foo` in `foo()`, `x.foo()`,
 * `Type::foo()`, `new Foo()`, `<Foo />` -- or `undefined` when the node is no
 * call or calls nothing by name. `stored.ts` reads a name written anywhere
 * else as a name used as a value.
 */
export function calledNameAt(node: Node): number | undefined {
  const callee = calleeOf(node) ?? constructedBy(node) ?? renderedBy(node);
  if (!callee || callee.kind === "computed") return undefined;
  return callee.kind === "through" ? callee.memberAt.start : callee.nameAt.start;
}

function calleeOfNode(written: Node): Callee {
  const callee = unwrapped(written);
  if (callee.childCount === 0) {
    return NAME_LEAF.test(callee.type)
      ? { kind: "bare", name: callee.text, nameAt: { start: callee.startIndex, end: callee.startIndex + callee.text.length } }
      : { kind: "computed" };
  }

  /*
   * A callee that is itself a call -- `pick()(1)` -- runs whatever that call
   * handed back, which has no name in the text (#400). Read as the inner
   * call's name, it was a second call of `pick`, and a body that runs
   * `double` that way was told it calls `pick` and `pick`. The test is
   * `calleeOf`'s own: a call is what carries `arguments`.
   *
   * Except where the inner call is one that reaches by any name --
   * `getattr(handler, name)()` -- whose doubt is the more exact one, and is
   * the reason the body gave before.
   */
  if (callee.childForFieldName("arguments")) {
    const inner = calleeOf(callee);
    return inner && inner.kind !== "computed" && REACHES_ANYTHING.has(inner.name) ? inner : { kind: "computed" };
  }
  /*
   * `foo::<T>()` in Rust is a `generic_function` wrapping the real callee, and
   * reading it as a member access made 66 Rust calls come back `computed` -- a
   * doubt about a name that was right there in the text.
   */
  const inner = callee.childForFieldName("function");
  if (inner) return calleeOfNode(inner);

  const object = callee.childForFieldName("object")
    ?? callee.childForFieldName("value")
    ?? callee.childForFieldName("path")
    ?? callee.child(0);
  const member = callee.childForFieldName("property")
    ?? callee.childForFieldName("attribute")
    ?? callee.childForFieldName("field")
    ?? callee.childForFieldName("name");
  if (!object || !member || member.childCount !== 0) return { kind: "computed" };
  if (OWN.has(object.text)) {
    return { kind: "own", name: member.text, nameAt: { start: member.startIndex, end: member.startIndex + member.text.length } };
  }
  // A receiver that is itself an expression -- `make().run()`, `a.b.c()` -- names
  // nothing this reader can look up. Treated as an unknown receiver rather than
  // as a computed callee: the member *is* readable, so the doubt it raises is
  // only about the name it is a member of.
  const through = object.childCount === 0 ? object.text : "";
  return {
    kind: "through", through, name: member.text,
    at: { start: object.startIndex, end: object.startIndex + object.text.length },
    memberAt: { start: member.startIndex, end: member.startIndex + member.text.length },
  };
}

/** 1-based line of a byte offset, counted the way an editor counts. */
const lineOf = (source: string, offset: number) => source.slice(0, offset).split("\n").length;

/** A name a local can be found to hold: the function it stands for, and where that is written. */
type Chosen = {
  name: string; at: { start: number; end: number };
  /** A method read off a value (#460): the call runs what `obj.m(..)` would. */
  callee?: Callee;
};

/**
 * Every function a routine's own local can hold when `call` calls it, or
 * `undefined` when that is not all written down (#417).
 *
 * `const check = __DEV__ ? (job) => checkRecursiveUpdates(seen, job) : NOOP`,
 * then `check(job)`: the call runs one of two things, and both are in the
 * text. The lambda is part of the routine, so its calls are already read as
 * the routine's; `NOOP` is a name, placed like any bare call. Following each
 * closes the call, where reading it as a call on a value (`local-callee`)
 * left the whole body open. The same shape is `f if fast else g` in Python,
 * `if c { f } else { g }` or a `match` in Rust, `a ?? b`, and an `if`/`else`
 * that assigns the local on each side. A function declared inside the
 * routine is the same case with one branch.
 *
 * Read as fields, the way `names.ts` reads bindings. Any one binding
 * this cannot follow is the old doubt: a parameter (the caller chooses), a
 * loop or `catch`, a destructuring, `+=`, a `global`, a value that is
 * computed (`table[k]`, `make()`; in Rust `obj.fn`, a field). Only the routine's own
 * bindings, and in TypeScript and Rust only one declared in a block the call
 * is inside: a name declared anywhere else can be set from anywhere else.
 */
function chosenCallees(routine: Node, name: string, call: Node, language: Language): Chosen[] | undefined {
  const named = (node: Node) => children(node).filter((child) => child.isNamed);
  const isName = (node: Node) => node.childCount === 0 && node.isNamed && node.text === name;
  const mentions = (node: Node) => {
    let hit = false;
    each(node, (inner) => { if (!hit && isName(inner)) hit = true; });
    return hit;
  };
  const token = (node: Node, test: (text: string) => boolean) =>
    children(node).find((part) => !part.isNamed && test(part.type));

  const chosen: Chosen[] = [];
  /** Every function `value` can be, pushed onto `chosen`; false when one is not written down. */
  const follow = (value: Node): boolean => {
    if (value.childCount === 0) {
      if (/^(null|undefined|None)$/.test(value.text)) return true; // calling it runs nothing
      if (!NAME_LEAF.test(value.type)) return false;
      chosen.push({ name: value.text, at: { start: value.startIndex, end: value.startIndex + value.text.length } });
      return true;
    }
    // `c ? f : g`, Rust's `if c { f } else { g }`.
    const consequence = value.childForFieldName("consequence");
    if (consequence) {
      const alternative = value.childForFieldName("alternative");
      return follow(consequence) && (!alternative || follow(alternative));
    }
    // A function written out: its calls are the routine's own and already read.
    if (parametersOf(value) || token(value, (text) => text === "lambda")) return true;
    // Python's `f if c else g`: no fields, and the condition between the two words.
    const ifWord = token(value, (text) => text === "if");
    const elseWord = token(value, (text) => text === "else");
    if (ifWord && elseWord) {
      return named(value).every((part) =>
        (part.startIndex > ifWord.startIndex && part.startIndex < elseWord.startIndex) || follow(part));
    }
    // Rust's `match`: every arm's value.
    const arms = value.childForFieldName("value") ? value.childForFieldName("body") : null;
    if (arms) {
      return named(arms).every((arm) => {
        const result = arm.childForFieldName("value");
        return result !== null && follow(result);
      });
    }
    // `a || b`, `a ?? b`, `a or b`: either side.
    const left = value.childForFieldName("left");
    const right = value.childForFieldName("right");
    if (left && right && token(value, (text) => /^(\|\||&&|\?\?|or|and)$/.test(text))) {
      return follow(left) && follow(right);
    }
    /*
     * `(f)`, and Rust's `else { g }` and `{ f }` -- the one thing inside, or
     * the block's last expression. A brace is a block only in Rust: in
     * TypeScript it opens an object, and calling one runs nothing written.
     */
    const inside = named(value);
    const opens = value.child(0)?.type;
    if (opens === "(" && inside.length === 1) return follow(inside[0]!);
    if (language === "rust" && (opens === "{" || opens === "else") && inside.length > 0) {
      return follow(inside[inside.length - 1]!);
    }
    /*
     * `append = parts.append`, `const run = this.run`: in Python and
     * JavaScript reading a method off a value hands back that method, and
     * calling the local runs what `parts.append(..)` would (#460) -- placed
     * as that call is, at the spot it was read. Not in Rust, where `obj.f`
     * is a field and calling what it holds runs whatever was stored there.
     */
    if (language !== "rust" && value.childForFieldName("object")
      && (value.childForFieldName("property") ?? value.childForFieldName("attribute"))) {
      const read = calleeOfNode(value);
      if (read.kind === "computed") return false;
      const at = read.kind === "through" ? read.memberAt : read.nameAt;
      chosen.push({ name: read.name, at, callee: read });
      return true;
    }
    return false;
  };

  let declared = false;
  let doubt = false;
  /**
   * Down from the routine, carrying two facts about where each node sits: the
   * block it is in, which in TypeScript and Rust has to hold the call for a
   * declaration there to be the one the call sees; and whether it is
   * somebody else's -- a member of a class written inside (`class X {
   * check() {} }`), or in Python a nested function's own local. Python has no
   * block scope, so there the routine is the block.
   */
  const visit = (node: Node, block: Node, foreign: boolean): void => {
    if (doubt) return;
    // A parameter anywhere in it: whoever calls passes what it holds.
    for (const field of ["parameters", "parameter"]) {
      const list = node.childForFieldName(field);
      if (list && mentions(list)) doubt = true;
    }
    if (token(node, (text) => text === "global" || text === "nonlocal") && mentions(node)) doubt = true;
    const seen = language === "python" || (call.startIndex >= block.startIndex
      && call.startIndex < block.startIndex + block.text.length);
    /*
     * Only what binds: a declaration, by `body.ts`' own suffix rule, an
     * assignment, or a loop or `catch`. A `name` field on anything else is a
     * use -- `<M n={1} />` names `M` on its element, and read as a
     * declaration it closed a body around a component nobody could see (#402).
     */
    const kind = /(_declaration|_definition|_item|_declarator|_signature)$/.test(node.type) ? "declaration"
      : /assignment/.test(node.type) ? "assignment"
      : /_(statement|clause)$/.test(node.type) ? "loop" : undefined;
    for (const field of foreign || !kind ? [] : ["name", "pattern", "left", "alias"]) {
      const target = node.childForFieldName(field);
      if (!target || !mentions(target)) continue;
      const assigns = token(node, (text) => text === "=");
      // Python declares a local by assigning it; the other two by a declaration.
      const declares = kind === "declaration" || (kind === "assignment" && language === "python");
      if (!isName(target)) {
        // A destructuring that binds it, or `obj.check = ...`.
        if (assigns) doubt = true;
        continue;
      }
      if (assigns) {
        const value = node.childForFieldName("value") ?? node.childForFieldName("right");
        if (!value || !follow(value)) doubt = true;
        if (declares && seen) declared = true;
      } else if (token(node, (text) => /^[^=!<>]+=$/.test(text)) || kind === "loop") {
        // `check ||= f`, or a loop or a `catch` binding it.
        doubt = true;
      } else if (declares) {
        // `let check;`, assigned further down -- or `function check() {}`, written out here.
        if (seen) declared = true;
      }
    }
    const container = node.childForFieldName("name") !== null && node.childForFieldName("body") !== null
      && parametersOf(node) === null;
    const nested = language === "python" && node.id !== routine.id && parametersOf(node) !== null;
    const inner = language !== "python" && /^(statement_block|block)$/.test(node.type) ? node : block;
    for (const child of children(node)) visit(child, inner, foreign || container || nested);
  };
  visit(routine, routine, false);
  return declared && !doubt ? chosen : undefined;
}

/**
 * The names a body can reach without naming them.
 *
 * Python and JavaScript have a built-in that calls a string, and a body that
 * uses one can call anything at all -- so the doubt is raised whatever name
 * was asked after, the same way a computed callee is.
 *
 * Each language's own, and only the built-in (#470): read by name in every
 * language, Python's `vd.call(...)`, Rust's `service.call(req)`, a
 * TypeScript `re.exec(s)` and Vue's own function `apply` all read as "could
 * call anything". JavaScript's `.call` and `.apply` run a function value, not
 * a name, and `valueCalled` reads them.
 */
const REACHES_ANYTHING_IN: Record<Language, ReadonlySet<string>> = (() => {
  const python = new Set(["getattr", "setattr", "eval", "exec", "__import__", "globals", "locals", "vars"]);
  const javascript = new Set(["eval", "Function"]);
  return { python, ts: javascript, tsx: javascript, js: javascript, rust: new Set<string>() };
})();

/** Any language's, for a reading that has no language to hand (`calleeOfNode`). */
const REACHES_ANYTHING = new Set(Object.values(REACHES_ANYTHING_IN).flatMap((names) => [...names]));

/**
 * Whether a bare call is one of its language's built-ins that call by name:
 * not something this file declares or imports under that name.
 */
function reachesAnything(callee: Callee, side: CallSide, bindings: Bindings, site?: Node): boolean {
  if (callee.kind !== "bare" || !REACHES_ANYTHING_IN[side.language].has(callee.name)) return false;
  if (!site) return true;
  const meaning = meaningOf(callee.name, side, bindings, site, "value").at;
  return meaning !== "bound" && meaning !== "declared" && meaning !== "imported";
}

/** The members JavaScript runs a function value through. */
const RUNS_A_VALUE = new Set(["call", "apply"]);
const JAVASCRIPT = new Set<Language>(["ts", "tsx", "js"]);

/**
 * Whether a call spelled this way may run something other than a routine of
 * that name: a built-in that calls by name (`getattr`, `eval`) or JavaScript's
 * `.call` / `.apply`, which run their receiver. Asked of the first step of a
 * route before an arrow over it is called wrong (`calls-indirect`): a
 * repository's own `getattr` or an object's own `call` method is placed
 * there, and the readers that place them are the ones #470 found unsure.
 */
export function spelledLikeARunner(name: string, language: Language): boolean {
  return REACHES_ANYTHING_IN[language].has(name) || (JAVASCRIPT.has(language) && RUNS_A_VALUE.has(name));
}

/**
 * What JavaScript's `x.call(thisArg, ...)` and `x.apply(thisArg, xs)` run
 * (#470): `x`, when `x` is a function -- `render.call(null, 1)` is a call of
 * `render`, `Object.prototype.hasOwnProperty.call(o, k)` a library's. When
 * `x` is a value the text can see is not a function, `call` is an ordinary
 * method of it.
 *
 * When nothing says which, the call stays a doubt about every name (`runs`):
 * a parameter's `handler.call(ctx, x)` runs whatever the caller passed, and
 * the "go to definition" the compiler gives at `call` is the built-in
 * `Function.prototype.call`, which says nothing about what runs. Asked
 * there, an answer inside the repository means a method of the repository's
 * named `call`; an answer outside means `x` is a function, read as the call
 * of `x` it is.
 */
function valueCalled(callee: Callee, side: CallSide, bindings: Bindings, site: Node, holder?: Node): Callee {
  if (!JAVASCRIPT.has(side.language) || callee.kind !== "through" || !RUNS_A_VALUE.has(callee.name)) return callee;
  const member = unwrapped(site.childForFieldName("function") ?? site);
  const object = member.childForFieldName("object");
  const value = object ? calleeOfNode(object) : undefined;
  if (!value || value.kind === "computed") return { ...callee, runs: "dynamic" };
  const placed = placeOf(value, { ...side, declarationAt: undefined }, bindings, site, holder);
  if ("why" in placed || placed.as === undefined) {
    const asked = side.declarationAt ? placeThroughDefinition(callee.memberAt, side) : undefined;
    if (asked?.file === EXTERNAL_RECEIVER) return value;
    if (asked && asked.as !== undefined && RUNS_A_VALUE.has(asked.as)) return callee;
    return { ...callee, runs: "receiver" };
  }
  if (placed.file === EXTERNAL_RECEIVER) return value;
  const there = placed.file === side.file ? side : side.open?.(placed.file);
  if (!there) return { ...callee, runs: "receiver" };
  if (isRoutine(there.source, placed.as, there.language)) return value;
  /*
   * A value the text places but cannot see is a function -- a field, a
   * constant: an object of its own with a `call` method, unless the compiler
   * says `call` here is the built-in. Then it is a function value, read as a
   * call of it, the way calling the value directly is.
   */
  const asked = side.declarationAt ? placeThroughDefinition(callee.memberAt, side) : undefined;
  return asked?.file === EXTERNAL_RECEIVER ? value : callee;
}

/**
 * The ones that only read or write by name (#431). Python's `getattr` hands
 * back an attribute, `setattr` stores one, and `vars`, `globals` and `locals`
 * hand back a namespace; none of them runs an ordinary function. What they can
 * run is an attribute hook -- `__getattr__`, a descriptor's `__get__`, a
 * property -- and `runsOnRead` keeps those a doubt. What comes back can still
 * be called, which is the doubt `quietReads` keeps.
 */
const READS_BY_NAME = new Set(["getattr", "setattr", "vars", "globals", "locals"]);

/** Builtins handed a value only to look at it: none of them calls it. */
const INSPECTS = new Set(["isinstance", "issubclass", "id", "type", "len", "bool", "callable", "hasattr"]);

/**
 * The `getattr`-like calls in one Python routine whose result goes nowhere it
 * could be run: compared, tested, read from, kept in a local -- never called
 * where it stands, handed to a call, returned, put into a field or a
 * container that is, used as a decorator or a context manager.
 *
 * Top-down, carrying whether the value at each node is handed on: a call's
 * callee is called, its arguments are handed on unless the call only looks
 * at them, and a container, a conditional or a walrus passes its context to
 * what is in it. A local is any other value whose origin is unknown, and a
 * call through one is a site of its own. A name bound by the file or the
 * routine (`getattr = ...`, `from x import getattr`) is not the builtin.
 */
function quietReads(routine: Node, bindings: Bindings, side: CallSide): Set<number> {
  const quiet = new Set<number>();
  /*
   * The built-in, and not something bound here under its name: a parameter,
   * an assignment, an import, a wildcard that may carry one. `names.ts`
   * answers it as it does for every other call (#468).
   */
  const builtin = (name: string, at: Node) => meaningOf(name, side, bindings, at, "value").at === "outside";
  /** Calls whose result is called where it stands: `getattr(x, "m")()`. */
  const calledHere = new Set<number>();
  const visit = (node: Node, handed: boolean): void => {
    const each_ = (child: Node | null, onward: boolean) => { if (child) visit(child, onward); };
    const rest = (onward: boolean, skip?: Node | null) => {
      for (let index = 0; index < node.childCount; index += 1) {
        const child = node.child(index);
        if (child && child.id !== skip?.id) visit(child, onward);
      }
    };
    switch (node.type) {
      case "call": {
        const callee = node.childForFieldName("function");
        const name = callee?.type === "identifier" && builtin(callee.text, node) ? callee.text : undefined;
        /*
         * A name written in the call reads or sets that attribute and nothing
         * else (#460): wherever its result goes, it goes as `x.name` would,
         * and `x.name` handed on is no call. Called where it stands it is
         * `x.name()`, a method of a value, which stays a doubt.
         */
        const written = name !== undefined && READS_BY_NAME.has(name) && !calledHere.has(node.id) && writtenAttribute(node);
        if (name !== undefined && READS_BY_NAME.has(name) && (!handed || written)) quiet.add(node.id);
        if (callee) {
          let inner: Node = callee;
          while (inner.type === "parenthesized_expression" && firstNamed(inner)) inner = firstNamed(inner)!;
          if (inner.type === "call") calledHere.add(inner.id);
        }
        each_(callee, true);
        // `getattr(x, n, default)` hands back `default` itself; what `isinstance` is given goes nowhere.
        const onward = name !== undefined && INSPECTS.has(name) ? false : name === "getattr" ? handed : true;
        each_(node.childForFieldName("arguments"), onward);
        return;
      }
      case "argument_list": case "keyword_argument": case "list_splat": case "dictionary_splat":
      case "parenthesized_expression": case "tuple": case "list": case "set": case "dictionary": case "pair":
      case "conditional_expression": case "boolean_operator": case "await": case "expression_list":
      case "list_comprehension": case "set_comprehension": case "dictionary_comprehension": case "generator_expression":
        rest(handed);
        return;
      case "named_expression":
        each_(node.childForFieldName("value"), handed);
        return;
      case "return_statement": case "yield": case "lambda": case "decorator": case "with_item":
        rest(true);
        return;
      case "assignment": case "augmented_assignment": {
        const left = node.childForFieldName("left");
        const kept = left !== null && /^(identifier|pattern_list|tuple_pattern|list_pattern)$/.test(left.type);
        each_(left, false);
        each_(node.childForFieldName("right"), !kept);
        return;
      }
      default:
        rest(false);
    }
  };
  visit(routine, false);
  return quiet;
}

/**
 * Whether a Python `getattr` or `setattr` names the attribute in the call
 * itself: its second argument is one plain string literal -- not an
 * f-string, not a sum, not a name. Then `getattr(x, "fields", d)` is
 * `x.fields` and `setattr(x, "fields", v)` is `x.fields = v`, which is how
 * the language defines the two (#460).
 */
function writtenAttribute(call: Node): boolean {
  const list = call.childForFieldName("arguments");
  const args = list ? children(list).filter((one) => one.isNamed && !/comment/.test(one.type)) : [];
  const name = args[1];
  if (!name || name.type !== "string" || args.some((one) => /splat|keyword_argument/.test(one.type))) return false;
  const start = children(name)[0];
  if (!start || start.type !== "string_start" || /[fFbB]/.test(start.text)) return false;
  return children(name).every((part) => /^(string_start|string_content|string_end)$/.test(part.type));
}

const DUNDER = /^__\w+__$/;
const ATTRIBUTE_HOOK = /^__(getattr|getattribute|setattr|delattr|get|set|delete)__$/;
const PLAIN_DECORATOR = /^@\s*(staticmethod|classmethod|(abc\.)?abstractmethod|(typing\.)?(overload|override))\s*$/;

/**
 * Whether reading or setting an attribute by name can run one of these
 * without a call to it being written (#431): a dunder -- `__getattr__`, a
 * descriptor's `__get__`, or any other the language runs on a value it was
 * handed -- or a routine under a decorator that may make it a descriptor,
 * `@property` and `@cached_property` among them. For a class: an attribute
 * hook of its own, or a routine of its own under such a decorator.
 */
function runsOnRead(side: { source: string; language: Language }, names: readonly string[]): boolean {
  if (side.language !== "python") return false;
  if (names.some((name) => DUNDER.test(name))) return true;
  const tree = parseSource(side.source, side.language);
  if (!tree) return true;
  const spans = names.flatMap((name) => typeSpans(side.source, side.language, name));
  const inside = (at: Node) => {
    const line = lineOf(side.source, at.startIndex);
    return spans.some(([first, last]) => first <= line && line <= last);
  };
  let runs = false;
  each(tree.rootNode, (node) => {
    if (runs) return;
    if (node.type === "function_definition") {
      if (ATTRIBUTE_HOOK.test(node.childForFieldName("name")?.text ?? "") && inside(node)) runs = true;
      return;
    }
    if (node.type !== "decorated_definition") return;
    const routine = node.childForFieldName("definition");
    if (routine?.type !== "function_definition") return;
    if (!names.includes(routine.childForFieldName("name")?.text ?? "") && !inside(routine)) return;
    for (let index = 0; index < node.childCount; index += 1) {
      const decorator = node.child(index);
      if (decorator?.type === "decorator" && !PLAIN_DECORATOR.test(decorator.text)) runs = true;
    }
  });
  return runs;
}

type Named = { routines: Node[]; declared: boolean; unreadable: boolean };
const named_ = new WeakMap<Tree, Map<string, Named>>();
const testNamesakes_ = new WeakMap<Tree, Set<number>>();

/**
 * The `#[test]` functions of a Rust tree that share their name with one that
 * is not a test (batch 7; owner decision: tests are not product calls). They
 * are left out of the routine of that name: regex-syntax's `parse_set_class`
 * read its test namesake's calls as its own.
 */
function rustTestNamesakes(tree: Tree, language: Language): Set<number> | undefined {
  if (language !== "rust") return undefined;
  let found = testNamesakes_.get(tree);
  if (!found) { found = testNamesakes(tree.rootNode); testNamesakes_.set(tree, found); }
  return found;
}

/**
 * Every routine of this name in this source.
 *
 * The rule and its reasoning are `constructs.ts`'s, and deliberately identical:
 * a routine is a declaration that has `parameters`, which is one of the three
 * facts `parse.ts` says holds in every grammar; a Rust `impl` block names its
 * type on a `type` field; and a box that names a *type* is scanned through the
 * routines inside it, because nobody draws a box for one method of a class.
 */
export function routinesNamed(
  source: string,
  routine: string,
  language: Language,
): Named {
  const tree = parseSource(source, language);
  if (!tree) return { routines: [], declared: false, unreadable: true };

  /*
   * Held against the tree rather than against the text, because what is
   * remembered here are nodes *inside* that tree -- they mean nothing once it
   * is freed. A weak key is exactly that lifetime: `parseSource` evicting a
   * tree makes every answer about it unreachable, so a stale node cannot come
   * back. The same file gets asked about a dozen different routines and every
   * one of those walked the whole tree again.
   */
  const found_ = named_.get(tree) ?? new Map<string, Named>();
  named_.set(tree, found_);
  const remembered = found_.get(routine);
  if (remembered) return remembered;

  const routines: Node[] = [];
  let declared = false;
  const tests = rustTestNamesakes(tree, language);
  each(tree.rootNode, (node) => {
    if (declarationName(node)?.text !== routine) return;
    if (tests?.has(node.id)) return;
    declared = true;
    const value = node.childForFieldName("value");
    if (parametersOf(node) ?? parametersOf(value)) {
      routines.push(node);
      return;
    }
    if (holdsRoutines(node)) routines.push(node);
  });
  const answer = { routines, declared, unreadable: false };
  found_.set(routine, answer);
  return answer;
}

/** Whether this declaration has a routine anywhere inside it. */
function holdsRoutines(node: Node): boolean {
  let found = false;
  each(node, (child) => {
    if (found || child.id === node.id) return;
    if (parametersOf(child)) found = true;
  });
  return found;
}

/**
 * Which files a bound name could have come from.
 *
 * The binding says `crate::a::b::foo` or `./layout` or `flask.app.Flask`, and
 * `deps.ts` has already turned this file's specifiers into repo-relative files.
 * A dependency answers for a binding when its specifier names the binding or a
 * module above it -- which is what the three readers record and the only way
 * one entry for `crate::a::b` can answer for a name inside it.
 *
 * An empty result is a binding whose specifier resolved to nothing, which means
 * a module outside this repository. That is a definite answer -- the far end is
 * inside it -- and not a doubt.
 */
function filesFor(specifier: string, imports: CallSide["imports"]): { files: Set<string>; known: boolean; library: boolean } {
  const files = new Set<string>();
  let known = false;
  /* Every dependency answering for the binding names a library (#469); one that does not is a doubt. */
  let library = true;
  /*
   * Python names a module by its whole dotted path, and `from a.b import x`
   * takes `x` from `a.b` -- never from `a`, though `a` covers it too (#468).
   * With both written in the file, the package's `__init__.py` answered
   * first and FastAPI's `from fastapi.responses import JSONResponse` was
   * placed at `fastapi/__init__.py`, 39 times. So the most specific module
   * written down above the name is the one it comes from.
   */
  const above = imports.filter((one) => one.file && one.specifier !== specifier && pathCovers(one.specifier, specifier));
  const nearest = Math.max(-1, ...above.map((one) => one.specifier.length));
  const python = !specifier.includes("::") && !specifier.includes("/") && imports.some((one) => one.file?.endsWith(".py"));
  for (const one of imports) {
    if (!pathCovers(one.specifier, specifier) && !pathCovers(specifier, one.specifier)) continue;
    known = true;
    if (!one.library) library = false;
    if (python && one.file && above.includes(one) && one.specifier.length < nearest) continue;
    if (one.file) files.add(one.file);
  }
  return { files, known, library: known && library && files.size === 0 };
}

/**
 * What a call's dependency list is, from what `deps.ts` read: every caller
 * builds `CallSide.imports` here, so none of them drops a field the
 * checker reads (#469).
 */
export function callImports(
  declared: ReadonlyArray<{ specifier: string; file?: string; library?: true }>,
): CallSide["imports"] {
  return declared.map((one) => ({
    specifier: one.specifier,
    ...(one.file ? { file: one.file } : {}),
    ...(one.library ? { library: true as const } : {}),
  }));
}

/**
 * How many files deep a forwarded name is followed.
 *
 * A re-export chain in real code is one hop -- `extract.py` passing on what
 * `extractors/objc.py` declares -- and three is well past anything measured.
 * The budget exists so a cycle of barrels cannot make one arrow expensive; it
 * runs out into a doubt, never into an answer.
 */
const FOLLOW_LIMIT = 3;

/**
 * Whether the name a file was asked for arrives at the far end.
 *
 * "yes" is the name declared there. "no" is a file that declares this name
 * itself and is not the far end -- a definite answer, which is what lets a
 * genuine name collision stay quiet instead of raising a doubt. Anything else
 * is "maybe", and the caller turns that into a refusal.
 */
function arrivesAt(
  name: string,
  file: string,
  side: CallSide,
  target: string,
  seen: Set<string>,
  depth = 0,
): "yes" | "no" | "maybe" {
  if (file === target) return "yes";
  if (seen.has(file) || depth >= FOLLOW_LIMIT) return "maybe";
  seen.add(file);

  const opened = side.open?.(file);
  if (!opened) return "maybe";
  const bindings = bindingsIn(opened.source, opened.language);
  if (!bindings) return "maybe";
  const top = moduleScope(opened.source, opened.language);
  if (bindings.importedTwice.has(name) || top?.ambiguous(name)) return "maybe";

  const onward = bindings.imported.get(name) ?? bindings.forwarded.get(name)
    ?? (top?.has(name, "value") === "other" ? bindings.shadowed.get(name) : undefined);
  if (!onward) {
    // Declared right here, and here is not the far end. The one place a
    // forwarding search gets to say no -- so only from a top the parser read
    // whole, never from the looser list a broken file falls back to.
    if (declaredAtTop(top, name) && !bindings.wildcard) return "no";
    /*
     * A barrel. `comesToRest` follows these to a unique answer and this only
     * ever looks for a **yes**: a wildcard whose targets do not lead to the
     * far end is not evidence that nothing does, because one of them may be
     * a package this reader cannot open. So the gain here is confirmations
     * (`@vue/shared` re-exporting `toRawType`, 20 arrows in one corpus that
     * came back `elsewhere`) and never a new way to say no.
     */
    for (const specifier of bindings.reExported) {
      const { files } = filesFor(specifier, opened.imports);
      for (const next of files) {
        if (arrivesAt(name, next, side, target, new Set(seen), depth + 1) === "yes") return "yes";
      }
    }
    return "maybe";
  }

  const { files } = filesFor(onward.specifier, opened.imports);
  if (files.has(target)) return "yes";
  if (files.size === 0) return "maybe";
  let maybe = false;
  for (const next of files) {
    // Under the far side's own spelling where the hop states one: a barrel
    // that writes `export { paint as render }` is passing on `paint` (#329).
    const answer = arrivesAt(onward.name ?? name, next, side, target, seen, depth + 1);
    if (answer === "yes") return "yes";
    if (answer === "maybe") maybe = true;
  }
  return maybe ? "maybe" : "no";
}

/**
 * A `receiver` doubt put to "go to definition", where the side offers it
 * (#416): `yes` when the compiler says the call lands on a routine of that
 * name in the far file, and the doubt it was otherwise.
 *
 * Only ever a confirmation. `placeOf` asks the same question for the
 * closed-body absence check, which has its own guards on what an answer
 * elsewhere may settle; this reading only looks for the call, and a
 * definition somewhere else leaves it looking. flask's `wsgi_app ->
 * AppContext.push` writes `ctx = self.request_context(environ)` and then
 * `ctx.push()`, and pyright knows `ctx` is an `AppContext` -- but this
 * reading stopped at `receiver` without asking anybody.
 */
function landsOnTarget(
  callee: Extract<Callee, { kind: "own" | "through" }>,
  side: CallSide,
  target: { file: string; names: Set<string> },
): "yes" | "receiver" {
  if (!side.declarationAt) return "receiver";
  const placed = placeThroughDefinition(callee.kind === "own" ? callee.nameAt : callee.memberAt, side);
  return placed?.file === target.file && placed.as !== undefined && target.names.has(placed.as) ? "yes" : "receiver";
}

/**
 * Whether one call site is a call to a name declared in the far file.
 *
 * `undefined` is "no", with certainty. A reason is "maybe, and the text does not
 * say", which is the whole point of this file.
 */
function resolves(
  callee: Callee,
  side: CallSide,
  bindings: Bindings,
  target: { file: string; names: Set<string>; ownerOnly?: boolean; readFor?: string },
  /** The call and its routine's holder, as `placeOf` takes them (#468). */
  site?: Node,
  holder?: Node,
): "yes" | CallsWithheld | undefined {
  if (callee.kind === "computed") return "computed";
  if (callee.kind === "through" && callee.runs) return callee.runs;
  if (reachesAnything(callee, side, bindings, site)) return "dynamic";
  /*
   * The gate: is this call even about the name being asked after? It is when
   * the call site spells it, and also when an import renamed it on the way in
   * -- `import { render as r }` makes `r()` a call to `render`, and comparing
   * only the spelling at the call site answered "not this one" to a call
   * written in plain sight (#329). Every grammar here has the form, so this
   * is one rule rather than a TypeScript exception.
   *
   * Only for a bare name. The alias in `import * as ns` renames the module,
   * and `ns.foo()` still calls whatever `foo` lives inside it.
   */
  const renamedTo = callee.kind === "bare" ? bindings.imported.get(callee.name)?.name : undefined;
  if (!target.names.has(callee.name) && !(renamedTo !== undefined && target.names.has(renamedTo))) {
    return undefined;
  }

  /*
   * A member of `self` is a member of whatever the routine belongs to, by
   * `placeOwn`'s rules (#468): that type's own method in this file, a class's
   * base written here, an object literal's own member. Anything else is not
   * in the text, and "go to definition" is asked.
   */
  if (callee.kind === "own") {
    const placed = placeOwn(callee, { ...side, declarationAt: undefined }, holder, site);
    /*
     * Over an owner view, a class tail read through its bases (#459): a
     * base's `self.write()` that a subclass declares again runs that
     * subclass's `write` on one of its own, which is not the base's -- aiohttp's
     * `BytesPayload` "calling" `Payload.write` through the inherited
     * `write_with_length` it replaces (fill study, 2026-11).
     */
    if (target.ownerOnly && target.readFor !== undefined && "file" in placed && placed.overridden
      && holder?.childForFieldName("name")?.text !== target.readFor) return "receiver";
    return "file" in placed && placed.file === target.file ? "yes" : landsOnTarget(callee, side, target);
  }

  const bound = callee.kind === "through" ? callee.through : callee.name;
  if (!bound) {
    if (callee.kind !== "through") return "receiver";
    return libraryReceiver(callee, side, bindings, site) ? undefined : landsOnTarget(callee, side, target);
  }
  /*
   * What the name means where it is written (#468), before any table is
   * asked: a local that shadows an import holds a value, a built-in is no
   * file of the repository, and a name two scopes declare is ambiguous only
   * where both are in sight.
   */
  if (site) {
    const meaning = meaningOf(bound, side, bindings, site, callee.kind === "bare" && site.type === "macro_invocation" ? "macro" : "value");
    if (meaning.at === "bound") return callee.kind === "through" ? landsOnTarget(callee, side, target) : "local-callee";
    if (meaning.at === "outside") {
      if (callee.kind !== "through") return undefined;
      return closedToAdditions(bound, callee.name, side) ? undefined : landsOnTarget(callee, side, target);
    }
    if (meaning.at === "unknown") return callee.kind === "through" ? landsOnTarget(callee, side, target) : meaning.why;
    if (meaning.at === "declared") {
      if (callee.kind === "through") return landsOnTarget(callee, side, target);
      return side.file === target.file ? "yes" : undefined;
    }
    if (meaning.at === "wildcard") {
      if (callee.kind === "through") return landsOnTarget(callee, side, target);
      return meaning.file === target.file ? "yes" : undefined;
    }
  }
  /*
   * Ambiguous as a name is not ambiguous at one position (#433), which is why
   * `placeOf` already asks there. anyhow's `error.rs` imports `Error` and also
   * holds `impl Error` blocks, so `Error::construct(...)`, written in plain
   * sight, never confirmed. Only ever a confirmation.
   *
   * With no answer the doubt is `receiver`, as for any member call whose
   * owner the text cannot place: a live check starts a language server only
   * for that reason (`wouldHelp`), so leaving it `ambiguous` meant nothing
   * was ever asked -- the first build of this moved no arrow on the bench.
   */
  const inside = site && (bindings.importedTwice.has(bound) || bindings.shadowed.has(bound))
    ? importedInside(bound, side, site) : undefined;
  if (inside === "ambiguous" || (inside === undefined && (site ? bindings.importedTwice : bindings.ambiguous).has(bound))) {
    return callee.kind === "through" ? landsOnTarget(callee, side, target) : "ambiguous";
  }

  const imported = inside ?? bindings.imported.get(bound);
  if (!imported) {
    /*
     * Not imported. Declared here is an answer -- the call means this file's own
     * -- and anything else is a name from a wildcard import, a global or an
     * ambient declaration, which the text does not place.
     *
     * The two are told apart because they send a reader to different places. A
     * bare `foo()` naming nothing is `unbound`: something brought that name into
     * scope invisibly. `thing.foo()` where `thing` is an ordinary local is
     * `receiver`: the name is placed, and what it is a member *of* is a value
     * whose type is not in the text. That is dynamic dispatch, and it is the
     * first hazard #189 lists.
     */
    if (!bindings.local.has(bound)) return callee.kind === "through" ? landsOnTarget(callee, side, target) : "unbound";
    /*
     * `through` before same-file, and the order is the whole of it (#254). A
     * bare `add()` in a file that declares `add` is this file's own.
     * `seen.add(x)` is a method on `seen`, and this file declaring an `add` of
     * its own says nothing about it -- `seen` is a `Set`. Asking "same file?"
     * before "written on a receiver?" answered `yes` to both: a green nothing
     * earned, and in the reverse direction a `backwards` red on an arrow whose
     * two ends are one file. `measure:calls`' checker referee put six of these
     * to a real compiler and got a standard-library method back every time --
     * `Set.add` and `Response.json` here, `Path::parent`, `Command::arg` and
     * `Read::read_to_end` in ripgrep. `placeOf` below already asks in this
     * order, and its own doc says the two must match.
     */
    if (callee.kind === "through") return landsOnTarget(callee, side, target);
    return side.file === target.file ? "yes" : undefined;
  }

  const { files, known, library } = filesFor(imported.specifier, side.imports);
  if (files.has(target.file)) return "yes";
  /*
   * Imported from a module that resolved to no file here. A package, almost
   * always -- and sometimes a workspace alias that is inside the repository and
   * that `resolve.ts` cannot place. Withheld, unless the reader knows it is a
   * library (#469) and the call is the library's own: a name it exports, or a
   * member of it as a module, as `placeOf` reads them.
   */
  if (files.size === 0) {
    if (library && libraryOwn(callee, imported, bound, side)) return undefined;
    return known ? "unplaced" : "unbound";
  }

  // Resolved, and to somewhere else. Follow it: the file it landed on may be
  // passing the name on from the far end.
  let maybe = false;
  for (const file of files) {
    const answer = arrivesAt(imported.name ?? callee.name, file, side, target.file, new Set());
    if (answer === "yes") return "yes";
    if (answer === "maybe") maybe = true;
  }
  return maybe ? "elsewhere" : undefined;
}

/**
 * The import a Python function writes for `name` itself, read from the
 * functions around `site`, innermost first: Python binds an imported name in
 * the function that imports it, for the whole of that function and the
 * functions written inside it, whatever else the module binds under that
 * name. rich's `Screen.__init__` writes `from rich.console import Group`
 * while the module imports `Group` from `.console` for the type checker;
 * the file-wide reading saw two spellings and called `Group(..)` ambiguous,
 * which a construction read as "not this one" (`constructionOf`).
 *
 * Asked only for a name the file binds more than one way. `ambiguous` when
 * the one function imports it twice over; `undefined` when no function
 * around the site imports it, and the module's reading stands. TypeScript
 * has no import inside a function, and Rust's `use` in a body is a scope
 * `names.ts` reads already.
 */
function importedInside(name: string, side: CallSide, site: Node): Binding | "ambiguous" | undefined {
  if (side.language !== "python") return undefined;
  for (const around of enclosing(side.source, side.language, site)) {
    if (around.type !== "function_definition") continue;
    const into: Bindings = {
      imported: new Map(), local: new Set(), ambiguous: new Set(), importedTwice: new Set(), shadowed: new Map(),
      forwarded: new Map(), wildcard: false, reExported: [],
    };
    // This function's own statements: a function or class written inside it is a scope of its own.
    const visit = (node: Node): void => {
      for (const child of children(node)) {
        if (child.type === "function_definition" || child.type === "class_definition" || child.type === "decorated_definition") continue;
        if (child.type === "import_from_statement" || child.type === "import_statement") bindPython(child, into);
        else visit(child);
      }
    };
    const body = around.childForFieldName("body");
    if (body) visit(body);
    if (into.importedTwice.has(name)) return "ambiguous";
    const found = into.imported.get(name);
    if (found) return found;
  }
  return undefined;
}

/**
 * The routines making one of a class runs, by the names a box gives them:
 * Python's `X(..)` runs `X.__new__` and `X.__init__`, TypeScript's
 * `new X(..)` runs `X`'s `constructor`. Rust has none -- `X::new()` is a
 * function like any other and `X { .. }` runs no code -- so a Rust head is
 * never asked this.
 */
const CONSTRUCTORS: Record<Language, ReadonlySet<string>> = (() => {
  const javascript = new Set(["constructor"]);
  return { python: new Set(["__init__", "__new__"]), ts: javascript, tsx: javascript, js: javascript, rust: new Set<string>() };
})();

/**
 * Whether one call makes one of a class whose own constructor is the head
 * (rich's `get_default_columns` writing `BarColumn()`, for "calls
 * `BarColumn.__init__`"). Before, the forward reading asked only whether the
 * call spelled the head's name, so a construction was "not this one", and
 * "it is the other way round" was then free to answer from any `__init__`
 * in the file that called the tail.
 *
 * Making one runs the class's own constructor and nothing else of it: the
 * class has to be the one the call names, declared in the head's file, and
 * declare a routine of that name in its own body -- one it only inherits is
 * not read here, and stays as it was. A box written `Class.method` names
 * which class (`owner`); a construction of another is not that one.
 *
 * And calling a value the routine binds itself -- a parameter, a local --
 * may be making whatever class it holds (marshmallow's
 * `_resolve_field_instance` runs `cls_or_instance()`): for a constructor
 * that is a doubt, `local-callee`, the one a call of a value of the head's
 * own name already raises. Python makes one by calling it; TypeScript only
 * by `new`.
 */
function constructionOf(
  callee: Callee,
  side: CallSide,
  bindings: Bindings,
  target: { file: string; head: CallSide & { names: string[]; owner?: string }; makers: ReadonlySet<string> },
  site: Node,
  holder?: Node,
): { ran: string } | CallsWithheld | undefined {
  if (callee.kind === "computed") return "computed";
  if (callee.kind === "own") return undefined;
  if (callee.kind === "bare" && meaningOf(callee.name, side, bindings, site, "value").at === "bound") return "local-callee";
  /*
   * A name the file binds two ways, one of which may be the head's file
   * (`try: from .console import Group` / `except: from .fallback import
   * Group`), may be making the head's class: a doubt, never "not this one",
   * which left "it is the other way round" free to answer.
   */
  const placed = resolves(callee, side, bindings, { file: target.file, names: new Set([callee.name]) }, site, holder);
  if (placed !== "yes" && !(placed === "ambiguous" && callee.kind === "bare")) return undefined;
  const type = callee.kind === "bare" ? bindings.imported.get(callee.name)?.name ?? callee.name : callee.name;
  if (target.head.owner !== undefined && type !== target.head.owner) return undefined;
  for (const declaration of typeDeclarationsOf(target.head.source, target.head.language, type)) {
    for (const member of namedKids(declaration.childForFieldName("body") ?? declaration)) {
      const routine = member.type === "decorated_definition" ? member.childForFieldName("definition") : member;
      const name = routine && parametersOf(routine) ? declarationName(routine)?.text : undefined;
      if (name !== undefined && target.makers.has(name)) return placed === "yes" ? { ran: name } : placed;
    }
  }
  return undefined;
}

/**
 * Every call one routine makes to the far end, and every reason to doubt the
 * answer if none was found.
 *
 * A confirmation needs one call site and nothing else. An absence needs the
 * whole body read without a doubt in it, which is the asymmetry the verdicts
 * below are built on.
 */
function callsTo(
  side: CallSide,
  routine: string,
  target: {
    file: string; names: Set<string>;
    /** A head an attribute read by name can run (#431): `runsOnRead`. */
    hooked?: boolean;
    /** Only a call reaching the head's own declaration counts (`callsBetween`'s `ownerOnly`). */
    ownerOnly?: boolean;
    /** The head's own side, when a doubt is to be asked whether it can be the head at all (`ruledOut`). */
    head?: CallSide & { names: string[]; owner?: string };
  },
  /** The nodes to read instead of the routines of that name: a class or struct tail's own code (#459). */
  own?: Node[],
): { evidence?: CallsEvidence; why?: CallsWithheld; ruledOutAt?: Array<{ start: number; end: number }> } {
  // A class read through its bases: a base's `self.x()` runs this class's `x` where it declares one.
  if (own && target.ownerOnly) target = { ...target, readFor: routine } as typeof target;
  const bindings = bindingsIn(side.source, side.language);
  if (!bindings) return { why: "unreadable" };

  const { routines, declared, unreadable } = own
    ? { routines: own, declared: true, unreadable: false }
    : routinesNamed(side.source, routine, side.language);
  if (unreadable) return { why: "unreadable" };
  if (routines.length === 0) return { why: declared ? "no-body" : "not-declared" };
  const tree = parseSource(side.source, side.language);
  const holders = tree ? holdersIn(tree.rootNode) : new Map<number, Node>();

  let why: CallsWithheld | undefined;
  let ruledOutAt: Array<{ start: number; end: number }> | undefined;
  // The head's names that making one of a class runs: asked of the forward reading only, where the head is known.
  const makers = new Set(target.head ? [...target.names].filter((name) => CONSTRUCTORS[target.head!.language].has(name)) : []);
  for (const body of routines) {
    if (incomplete(body)) { why ??= "incomplete"; continue; }
    let found: CallsEvidence | undefined;
    const quiet = side.language === "python" && !target.hooked ? quietReads(body, bindings, side) : undefined;
    const nested = new Set<number>();
    const visit = (node: Node): void => {
      if (found) return;
      /*
       * A macro's arguments are loose tokens rather than a tree. Where they
       * are read as code (#471), the calls in them are asked about like any
       * other; what is left is a doubt only when the expansion may run more
       * than is written and the name being asked after is somewhere in those
       * tokens -- otherwise every unread `println!` in Rust would silence
       * every question.
       */
      if (node.type === "token_tree") {
        if (nested.has(node.id)) return;
        each(node, (inner) => { if (inner !== node && inner.type === "token_tree") nested.add(inner.id); });
        const macro = readMacro(node, side, bindings);
        if (macro.open && [...target.names].some((name) => wholeName(name).test(node.text))) {
          why ??= "macro";
        }
        for (const top of macro.tops ?? []) each(top, visit);
        return;
      }
      const written = calleeOf(node);
      // `new X()` and TypeScript's `super(..)`, asked about only for a constructor at the head (`constructionOf`).
      const making = !written && makers.size > 0 ? constructedBy(node) : undefined;
      if (!written && !making) return;
      const holder = holders.get(body.id) ?? ownHolder(body);
      const callee = written ? valueCalled(written, side, bindings, node, holder) : making!;
      let answer = written ? resolves(callee, side, bindings, target, node, holder) : undefined;
      let ran = callee.kind === "computed" ? "" : callee.name;
      if (answer === undefined && makers.size > 0 && (making || target.head!.language === "python")) {
        const made = constructionOf(callee, side, bindings, { file: target.file, head: target.head!, makers }, node, holder);
        if (typeof made === "object") { answer = "yes"; ran = made.ran; }
        else answer = made;
      }
      if (answer === undefined) return;
      // Read or set by name, and the result runs nowhere: no call to the head (#431).
      if (answer === "dynamic" && quiet?.has(node.id)) return;
      /*
       * A call that might be the head, and cannot be: it passes arguments
       * the head does not take. The same question the closed reading puts to
       * the same call (`ruledOut`), so the two agree on what is a doubt.
       */
      if (target.head && (answer === "computed" || answer === "local-callee" || answer === "receiver")) {
        const handed = answer === "receiver" ? node.childForFieldName("arguments") : null;
        const site = {
          ...siteOf(callee, side, node, { why: answer }),
          ...(handed !== null && handsAFunction(handed, side, bindings, holder, body) ? { handsOn: true as const } : {}),
        };
        if (ruledOut(site, { ...side, routine }, target.head)) {
          ruledOutAt ??= [];
          if (site.nameAt) ruledOutAt.push(site.nameAt);
          return;
        }
      }
      if (answer === "yes") {
        found = {
          name: ran,
          inside: routine,
          line: lineOf(side.source, node.startIndex),
          wrote: node.text.replace(/\s+/g, " ").slice(0, 80),
        };
        return;
      }
      why ??= answer;
    };
    each(body, visit);
    if (found) return { evidence: found };
  }
  return { ...(why ? { why } : {}), ...(ruledOutAt ? { ruledOutAt } : {}) };
}

/**
 * A class read whole -- the tail of "Injector calls loadProvider" -- holds the
 * methods inside it, so `this.loadProvider()` in one of them is judged against
 * that class (#468). `holdersIn`'s rule for what holds: a body and a name (or
 * an `impl`'s type), and no parameters of its own.
 */
function ownHolder(body: Node): Node | undefined {
  const holds = parametersOf(body) === null && body.childForFieldName("body") !== null
    && (body.childForFieldName("name") ?? body.childForFieldName("type")) !== null;
  return holds ? body : undefined;
}

/**
 * Whether the tail calls the head, and whether the call runs the other way.
 *
 * `from.routine` is the one symbol the tail box stands for; `to.names` is every
 * symbol the head box stands for, and any one of them is enough -- the same
 * any-of-the-members rule the other checks use.
 *
 * The backwards question is asked by reading the head's own routines, so the
 * accusation rests on something found. It is refused unless **both** languages
 * carry a licence, and that is stricter than `constructs.ts`: half of a
 * backwards verdict is the absence in the forward direction, and an absence
 * read by a reader nobody has measured is not evidence of anything (#198).
 */
export function callsBetween(
  from: CallSide & { routine: string },
  to: CallSide & {
    names: string[];
    /**
     * Asked over an owner view (`owner.ts`): only a call that reaches the
     * head's own declaration may confirm. A `self.write()` in a base class
     * that a subclass declares again runs the subclass's `write` on one of
     * those, so it is not that.
     */
    ownerOnly?: boolean;
    /**
     * The class a box written `Class.method` names (`owner.ts`'s
     * `pickingOwner`). Read only where making one of a class is the call
     * (`constructionOf`): making another class runs none of this one's code.
     */
    owner?: string;
  },
  /**
   * Whether a call the other way is an answer (#417). `@builds` reads Python
   * through this function, and there a call from the head to the tail is a
   * construction only when the tail is a class; otherwise it is no answer,
   * and the question goes on to whether the tail's own calls close.
   */
  backwards = true,
  /**
   * `@builds` asking (#503): the head is a class, and the question is only
   * whether the body creates one. A call to a plain routine in the class's own file -- one of its methods,
   * most often, run on a value that already exists -- creates none, so it is not a reason
   * to stay quiet (`plainRoutinesOnly`).
   */
  madeOnly = false,
): CallsVerdict {
  const wanted = new Set(to.names);
  /*
   * A class or struct at the tail (#459) is read as its own code: the
   * declaration and, in Rust, every `impl` of it in this file -- generic
   * ones too, which a name match never found (`impl<'a> Reader<'a>`).
   */
  const typeTail = typeTailOf(from.source, from.language, from.routine);
  const forward = callsTo(from, from.routine, {
    file: to.file, names: wanted, hooked: runsOnRead(to, to.names), ...(to.ownerOnly ? { ownerOnly: true } : {}), head: to,
  }, typeTail?.nodes);
  if (forward.evidence) return { verdict: "confirmed", evidence: forward.evidence };
  /*
   * A doubt reading forwards was the end of it until #357: the text could not
   * see a call, so it could not say the call was absent. The Rust compiler's
   * list can -- a call inside a macro is in it -- so for a Rust tail it has,
   * the question goes on to the closed reading, which asks the compiler.
   */
  const compiled = forward.why ? compiledBodiesFor(from, to.names) : undefined;
  /*
   * Unless the head is a value the tail never names (`valueNeverNamed`): a
   * doubt about some call in the tail is then not a doubt about this arrow,
   * and the closed reading below says so. Not past a tail that was not read
   * to the end.
   */
  const unread = forward.why === "unreadable" || forward.why === "incomplete" || forward.why === "no-body" || forward.why === "not-declared";
  if (forward.why && !compiled && (unread || !valueNeverNamed(from, to))) return { verdict: "withheld", why: forward.why };

  /*
   * And the compiler's list may show the call the text could only doubt
   * (#434): `ok!(self.parse_long_arg(..))`. Its path has to be the head's
   * own, not just its name -- see `ownCallIn`.
   */
  const listed = compiled ? listedCall(from, to, compiled) : undefined;
  if (listed) return { verdict: "confirmed", evidence: listed };

  if (!mayAccuse("calls", from.language) || !mayAccuse("calls", to.language)) {
    return { verdict: "withheld", why: "unlicensed" };
  }
  /*
   * The text doubted the forward direction, so only the compiler may settle
   * it -- before `backwards` below, which main never reached past a doubt
   * and must not reach now on anything weaker than the compiler's "never".
   */
  if (compiled) {
    const settled = compiledVerdict(compiled, to);
    if ("why" in settled) return { verdict: "absent", notClosed: settled.why };
  }

  /*
   * Nothing found this way round. Before answering, ask whether it runs the
   * other way -- which is the only accusation this word is entitled to, and the
   * only one that rests on something found.
   *
   * A doubt on the way back is not a withheld verdict: the forward direction was
   * read cleanly, so the honest answer is that no call was found, which is
   * `absent` and is silence either way.
   */
  const back = { file: from.file, names: new Set([from.routine]), hooked: runsOnRead(from, [from.routine]) };
  /*
   * Unless the tail runs code its text does not show (#484): a function it
   * hands to a routine that runs it, or a call to something replaced at run
   * time. Then "no call this way round" was read off half the body, and
   * whatever the head calls back says nothing about the arrow. Asked only
   * here, where something is about to accuse.
   */
  let given: ReturnType<typeof runsWhatItIsGiven> | null = null;
  const runsGiven = () => given === null ? (given = runsWhatItIsGiven(from)) : given;
  for (const name of backwards ? to.names : []) {
    const reverse = callsTo(to, name, back);
    if (!reverse.evidence) continue;
    /*
     * A class tail's "backwards" is the plain verdict it always had (#459):
     * before the class was read as its routines, this guard found no body
     * of that name and never held one back. Reading the class does not
     * change what the head's code calls, and the first class-tail prototype
     * lost true reds by letting the new reading replace old answers.
     */
    if (typeTail || !runsGiven()) {
      return { verdict: "backwards", evidence: reverse.evidence, ...(forward.ruledOutAt ? { ruledOutAt: forward.ruledOutAt } : {}) };
    }
    break;
  }

  /*
   * Still nothing found either way. Before falling through to silence, ask
   * the other question this word can now answer (#233): not "did the text
   * happen to show a call", but "did the tail's whole call set get read, and
   * is the head genuinely absent from it". That is a licence of its own --
   * `from.language` only, since the reading being closed is entirely about
   * `from`'s body and `to.file` is only ever compared as a string here, never
   * read.
   */
  if (!mayAccuse("calls", from.language, "absence")) {
    return { verdict: "absent", notClosed: "unlicensed" };
  }
  /*
   * A class with no routine at all is answered where it always was: the
   * kind check (#297) says it has no code that runs and to draw the arrow
   * from a routine, which is the better sentence. A Rust struct is not,
   * because its code may be in an `impl` anywhere in the crate; reading the
   * whole crate is what lets it answer here.
   */
  if (typeTail && typeTail.routines.length === 0 && from.language !== "rust") {
    return { verdict: "absent", notClosed: "routine-not-found" };
  }
  const closed = closedBodyRefutes(from, to, compiled, madeOnly);
  /*
   * A reason the closed reading found comes first: it may be one a compiler
   * can still answer, and a live check asks only about the reason it is
   * shown. Where the reading closed, the code the tail runs without writing
   * it keeps it open (#484).
   */
  const given_ = "why" in closed ? undefined : runsGiven();
  if (given_) return { verdict: "absent", notClosed: given_ };
  if ("reached" in closed) return { verdict: "wrong-routine", evidence: closed.reached };
  if ("evidence" in closed) return { verdict: "refuted", evidence: closed.evidence };
  return { verdict: "absent", notClosed: closed.why };
}

/**
 * Whether every call `from.routine` makes was read, resolved, and none of
 * them reaches `to.file` -- the closed-body absence `callsBetween` may now
 * accuse from (#233), independent of the backwards check above.
 *
 * A `why` for anything short of certain: an unreadable file, a routine
 * `callSitesIn` never saw, any call site left unplaced (an open body, exactly
 * as today), any placement landing at `to.file` (genuinely present, not this
 * word's business here), or any placed site whose receiver resolved to a
 * type that is not concrete (item 14's own caveat, docs/claim-vocabulary.md)
 * -- the one known way a closed reading can still be wrong, so it withholds
 * rather than accuses on the strength of one.
 *
 * It returns that `why` rather than a bare `undefined` (#324). Every one of
 * those five exits is a different piece of work to do, and collapsing them
 * into one absent answer is what left the ranking unbuildable: the caller
 * could see that the reading stopped and never which wall it hit.
 *
 * **The first wall wins, and the walk stops there.** A body with an
 * unresolvable receiver and a computed call is one arrow, counted once, under
 * whichever came first in the text. Counting every wall per body would say
 * more about how long the routine is than about what blocks it, and the
 * ranking this feeds is a ranking of arrows.
 *
 * `routinesNamed` allows more than one declaration to share a name (an
 * overload set); this asks the same question `callsTo` does, over all of
 * them, because "the routine has no call reaching `to`" is not established
 * until none of its declarations does.
 */
function closedBodyRefutes(
  from: CallSide & { routine: string },
  to: CallSide & { names: string[] },
  /** Already read by `callsBetween`, when it had to be. */
  known?: CompiledTail,
  madeOnly = false,
): { evidence: CallsRefutedEvidence } | { reached: CallsWrongRoutineEvidence } | { why: CallsNotClosed } {
  const closed = closedBodyRead(from, to, known, madeOnly);
  /*
   * The reading stopped at a call it could not account for. A value at the
   * head that the tail never names is called by none of them, whatever each
   * turns out to run (`valueNeverNamed`). Asked only here, after every
   * reading that can close has had its turn, so a red that already stood
   * keeps the sentence it had.
   */
  if (!("why" in closed) || !valueNeverNamed(from, to)) return closed;
  const reading = ownBodies(from);
  const bodies = reading.read ? reading.bodies : [];
  if (bodies.length === 0) return closed;
  return { evidence: {
    routine: from.routine,
    line: typeTailOf(from.source, from.language, from.routine)?.line ?? bodies[0]!.line,
    sites: bodies.reduce((total, body) => total + body.sites.length, 0),
    valueNeverNamed: true, ruledOutAt: [],
  } };
}

/** `closedBodyRefutes` without the last question: the text reading, and for a Rust tail the compiler's list. */
function closedBodyRead(
  from: CallSide & { routine: string },
  to: CallSide & { names: string[] },
  known?: CompiledTail,
  madeOnly = false,
): { evidence: CallsRefutedEvidence } | { reached: CallsWrongRoutineEvidence } | { why: CallsNotClosed } {
  const text = textClosed(from, to, madeOnly);
  /*
   * Closed, and still not the end of it: every call the text wrote was
   * placed, and the head can run without being written as one. A body can
   * hand the head on by name -- `xs.map(double)`, `sorted(xs, key=double)`,
   * `onClick={double}` -- to something that runs it (#359; Rust's
   * `map(double)` was #357). And in Rust `a + b` runs `add`, `?` runs `from`,
   * a scope's end runs `drop`. Each of those went red on a correct arrow.
   */
  const closedByText = (): typeof text => {
    const unwritten = (from.language === "rust" ? calledImplicitly(from, to, known) : undefined)
      ?? (handsOnHead(from, to) ? "named" : undefined);
    if (unwritten) return { why: unwritten };
    if ("reached" in text) {
      /*
       * A call that lands on another routine of the head's file is no more
       * evidence than no call at all, when the head is one the language runs
       * unwritten: `with console:` runs `__enter__` and `__exit__` beside the
       * `console.print(..)` it wrote (rich's `FileProxy.write`, found by calls
       * recorded while its tests ran). So the near miss asks the compiler the
       * same question the plain absence does. Not `handedOutside`: a library
       * handed a value is #401's question, asked where nothing reached the file.
       */
      const ran = runByTheLanguage(from, to);
      return ran ? { ...text, reached: { ...text.reached, implicit: ran } } : text;
    }
    const implicit = "evidence" in text ? runByTheLanguage(from, to) ?? handedOutside(from, to) : undefined;
    return implicit && "evidence" in text ? { evidence: { ...text.evidence, implicit } } : text;
  };
  /*
   * Closed only because a macro's tokens were read (#471): where rustc built
   * the tail, its list judges the body as it did when every macro was a
   * doubt. It sees past what a template does that the text reads as written
   * (a local named like the head, a switched-off region). With no list, the
   * text's own reading stands.
   */
  const macrosRead = !("why" in text) && text.readMacros === true;
  if (!("why" in text) && !known && !macrosRead) return closedByText();
  /*
   * The text stopped, or the forward reading doubted before it got here
   * (`known`). For a Rust tail the compiler built, its list is the second
   * reading (#357) -- and only the second: where the text closes on its own
   * it keeps its verdict and its evidence, because it placed every call at a
   * file and the compiler's list names functions without saying whose they
   * are. After a forward doubt the compiler's "never" is required first.
   */
  const compiled = known ?? compiledBodiesFor(from, to.names);
  if (!compiled) return macrosRead ? closedByText() : text;
  const verdict = compiledVerdict(compiled, to);
  if ("why" in verdict) return { why: verdict.why };
  if (!("why" in text) && !macrosRead) return closedByText();
  // A struct at the tail (batch 7): the list was read only where its `impl`s are the whole of it.
  const structTail = typeTailOf(from.source, from.language, from.routine);
  const first = routinesNamed(from.source, from.routine, "rust").routines[0];
  return {
    evidence: {
      routine: from.routine,
      line: structTail ? structTail.line : first ? lineOf(from.source, first.startIndex) : 1,
      sites: verdict.sites,
    },
  };
}

/** What the compiler's bodies say about the head: never, with how many calls, or why they cannot. `measure:compiled-calls` asks this too. */
export function compiledVerdict(
  compiled: CompiledTail,
  to: CallSide & { names: string[] },
): ReturnType<typeof compiledRefutes> {
  const ownTrait = (written: string) => traitDeclaredHere(to, written);
  /*
   * A `#[cfg]` region the build left out is in no list (batch 8). One that
   * names no head may still run a head that is a library trait's method
   * without its name: `x?` runs `from`, `a == b` runs `eq`, a value going out
   * of scope runs `drop`. So such a head stays a doubt past one that runs
   * anything at all; one of names and literals runs nothing (`regionRuns`).
   */
  if (compiled.unbuilt.some((region) => region.runs)
    && traitImplsOf(to.source, new Set(to.names)).some((one) => !ownTrait(one.trait))) return { why: "called-implicitly" };
  return compiledRefutes(compiled.bodies, { names: to.names, source: to.source, ownTrait }, compiled.generics);
}

/** What `compiledBodiesFor` found: the bodies, and the type parameters in scope where they were declared. */
export interface CompiledTail {
  bodies: CompiledBody[];
  generics: Set<string>;
  /** Source ranges a `#[cfg(..)]` inside the routine switched off: code rustc may never have read. */
  unbuilt: Array<{ start: number; end: number; runs: boolean }>;
  /**
   * The list's call lines are the whole of what the routine calls (batch 7,
   * `compiledBodiesFor`): what rule 7 needs before a type named off them is
   * "not called". False, every reader falls back to the words it used before.
   */
  exact: boolean;
}

/**
 * Whether the head is a method of a trait this repository does not declare
 * -- `Add`, `From`, `Display`, `Drop`, a library's trait (#357). The
 * language or the library runs those on the caller's behalf, on values
 * whose types the text does not always write down: a field, a `Result<T>`
 * alias hiding the error type. A trait the repository declares is only ever
 * called by name.
 */
function calledImplicitly(
  from: CallSide & { routine: string },
  to: CallSide & { names: string[] },
  known?: CompiledTail,
): "called-implicitly" | undefined {
  const names = new Set(to.names);
  if (!traitImplsOf(to.source, names).some((one) => !traitDeclaredHere(to, one.trait))) return undefined;
  /*
   * Unless the compiler's list says it never happens (#434): every call the
   * body makes is to this crate, it drops nothing, and none is the head --
   * so no library runs anything for it. `compiledRefutes` holds that rule;
   * this is the text-closed reading asking it too.
   */
  const compiled = known ?? compiledBodiesFor(from, to.names);
  return compiled && !("why" in compiledVerdict(compiled, to)) ? undefined : "called-implicitly";
}

/**
 * Methods TypeScript and JavaScript run on a value without the call being
 * written: coercion (`+m`, `` `${m}` ``, `'x' + m`), `JSON.stringify`,
 * `await`. The language's own list, from the spec -- the same footing as a
 * Python dunder's name.
 */
const RUN_BY_JAVASCRIPT = new Set(["toString", "valueOf", "toLocaleString", "toJSON", "then"]);

/**
 * Whether the head is a method the language runs on the caller's behalf, and
 * if so the values the tail's body uses, where the compiler is asked which
 * method that name lands on (#384). Python's dunders and JavaScript's
 * coercion and protocol methods; Rust has `calledImplicitly`.
 *
 * A value is a name used as one: anything but the object of a member access
 * (`m.cents` reads a field; it runs no protocol method on `m`). An operand, an
 * argument, a loop's iterable, a dict key, a callee (`m()` is `__call__`), a
 * returned name -- each is a value the language may run one on.
 */
function runByTheLanguage(
  from: CallSide & { routine: string },
  to: CallSide & { names: string[] },
): CallsRefutedEvidence["implicit"] {
  const name = to.names.find((one) => from.language === "python"
    ? /^__\w+__$/.test(one)
    : (from.language === "ts" || from.language === "tsx" || from.language === "js") && (RUN_BY_JAVASCRIPT.has(one) || one.startsWith("[Symbol.")));
  if (!name) return undefined;
  const values: Array<{ name: string; start: number; end: number }> = [];
  const seen = new Set<number>();
  for (const routine of ownNodes(from)) {
    const body = routine.childForFieldName("body")
      ?? routine.childForFieldName("value")?.childForFieldName("body");
    if (!body) continue;
    const notValues = new Set<number>();
    each(body, (node) => {
      const member = node.childForFieldName("attribute") ?? node.childForFieldName("property");
      const object = member ? node.childForFieldName("object") : null;
      if (object) notValues.add(object.startIndex);
    });
    each(body, (node) => {
      if (node.childCount !== 0 || (node.type !== "identifier" && node.type !== "this")) return;
      if (notValues.has(node.startIndex) || seen.has(node.startIndex)) return;
      seen.add(node.startIndex);
      values.push({ name: node.text, start: node.startIndex, end: node.startIndex + node.text.length });
    });
  }
  return { name, values };
}

/**
 * Whether the head is a method, and the tail hands values to code outside the
 * repository that may run it (#401) -- and if so, those values, for the
 * compiler to be asked whether the head is a method of any of them.
 *
 * `json.dump(d, w)` runs `w.write`, and `print(x, file=w)` does too. The
 * closed reading placed both calls outside the repository and counted that as
 * reaching nothing here, which is only true of what was handed over if the
 * library calls nothing back on it. #361 answered that for a function handed
 * on by name; this is the same doubt for an object, whose methods run without
 * their names appearing at all. So: every value written among the arguments
 * of a call placed outside, put to `memberAt` exactly as `runByTheLanguage`'s
 * are. No list of the library routines that call back -- any of them may.
 *
 * Not Rust: code outside a crate can only run one of its methods through a
 * trait, and a head that implements a trait from elsewhere is already
 * `calledImplicitly`'s.
 */
function handedOutside(
  from: CallSide & { routine: string },
  to: CallSide & { names: string[] },
): CallsRefutedEvidence["implicit"] {
  if (from.language === "rust") return undefined;
  const tree = parseSource(to.source, to.language);
  if (!tree) return undefined;
  const holders = holdersIn(tree.rootNode);
  const name = to.names.find((one) => routinesNamed(to.source, one, to.language).routines
    .some((routine) => parametersOf(routine) && holders.has(routine.id)));
  if (!name) return undefined;

  const reading = ownBodies(from);
  if (!reading.read) return undefined;
  const outside = new Set<number>();
  for (const body of reading.bodies) {
    for (const site of body.sites) if (site.file === EXTERNAL_RECEIVER && site.nameAt) outside.add(site.nameAt.start);
  }
  if (outside.size === 0) return undefined;

  const values: Array<{ name: string; start: number; end: number }> = [];
  const seen = new Set<number>();
  for (const routine of ownNodes(from)) {
    const body = routine.childForFieldName("body")
      ?? routine.childForFieldName("value")?.childForFieldName("body");
    if (!body) continue;
    each(body, (call) => {
      const callee = calleeOf(call) ?? constructedBy(call);
      if (!callee || callee.kind === "computed") return;
      const at = callee.kind === "through" ? callee.memberAt : callee.nameAt;
      const handed = call.childForFieldName("arguments");
      if (!handed || !outside.has(at.start)) return;
      /*
       * A value is a name used as one, as in `runByTheLanguage`: not the
       * object of a member access, not a keyword's own name (`file` in
       * `file=w` names a parameter, not a value), and not what a call inside
       * the arguments calls -- `get` in `list(hooks.get("request"))` is run
       * here, and what is handed on is its result (httpx's `event_hooks`, on
       * the bench).
       */
      const notValues = new Set<number>();
      each(handed, (node) => {
        const inner = calleeOf(node) ?? constructedBy(node);
        if (inner && inner.kind !== "computed") notValues.add((inner.kind === "through" ? inner.memberAt : inner.nameAt).start);
        const member = node.childForFieldName("attribute") ?? node.childForFieldName("property");
        const object = member ? node.childForFieldName("object") : null;
        if (object) notValues.add(object.startIndex);
        const keyword = node.childForFieldName("value") ? node.childForFieldName("name") : null;
        if (keyword) notValues.add(keyword.startIndex);
      });
      each(handed, (node) => {
        if (node.childCount !== 0 || (node.type !== "identifier" && node.type !== "this")) return;
        if (notValues.has(node.startIndex) || seen.has(node.startIndex)) return;
        seen.add(node.startIndex);
        values.push({ name: node.text, start: node.startIndex, end: node.startIndex + node.text.length });
      });
    });
  }
  return values.length > 0 ? { name, values, outside: true } : undefined;
}

/**
 * Whether the tail's body names the head anywhere it does not call it (#359).
 *
 * A name that is not a call's callee is the routine handed on as a value --
 * an argument, a property, a field, a return -- and whatever receives it may
 * run it. So this asks the grammar nothing about *where* the name sits: any
 * named leaf spelt as the head, at a position no call site claims, is
 * enough. That is one rule in every grammar, and no list of `map`, `sorted`
 * and `setTimeout` to go stale (docs/reading-a-grammar.md).
 *
 * "Spelt as the head" is those of the head's names its file declares as a
 * routine, and any name this file imports *as* one of them -- `import {
 * double as twice }`, `use crate::b::double as twice` -- or imports from the
 * head's file without saying under which name, as a default import does.
 * `B.double` needs nothing extra: `double` is a leaf of its own. Only what
 * runs can be handed on to run: an arrow at a type whose name the body
 * writes as a type (`as Point`) is still a wrong arrow.
 *
 * Only a body is read. An overload's signature has none, and its type
 * parameters are not a value being handed anywhere.
 *
 * It can withhold on a body that only shares a word with the head -- a local
 * called `double` -- and that is the side to be wrong on.
 */
function handsOnHead(
  from: CallSide & { routine: string },
  to: CallSide & { names: string[] },
): boolean {
  const names = new Set(to.names.filter((name) => isRoutine(to.source, name, to.language)));
  if (names.size === 0) return false;
  for (const [local, binding] of bindingsIn(from.source, from.language)?.imported ?? []) {
    if (binding.name !== undefined ? names.has(binding.name) : !binding.namespace
      && from.imports.some((one) => one.specifier === binding.specifier && one.file === to.file)) {
      names.add(local);
    }
  }

  const reading = ownBodies(from);
  const called = new Set<number>();
  if (reading.read) {
    for (const body of reading.bodies) {
      for (const site of body.sites) if (site.nameAt) called.add(site.nameAt.start);
    }
  }
  let named = false;
  /*
   * A class tail's own methods are declared inside what is read (#459), and
   * a method's declared name is not the method handed anywhere: clap's
   * `ParsedArg` declares `is_long` and never calls it.
   */
  const declaring = new Set((typeTailOf(from.source, from.language, from.routine)?.routines ?? [])
    .map((one) => (one.childForFieldName("name") ?? one.childForFieldName("key"))?.startIndex));
  for (const routine of ownNodes(from)) {
    const body = routine.childForFieldName("body")
      ?? routine.childForFieldName("value")?.childForFieldName("body");
    if (!body) continue;
    each(body, (node) => {
      if (named || node.childCount !== 0 || !node.isNamed || declaring.has(node.startIndex)) return;
      if (names.has(node.text) && !called.has(node.startIndex)) named = true;
    });
  }
  return named;
}

/** Member reads a value can be written as: `self.run`, `this.flush`, `obj.method`. */
const MEMBER_READ = new Set(["member_expression", "attribute", "field_expression"]);

/**
 * The routines of this repository's that `routine` hands to code outside it
 * (#469): `xs.map(helper)`, `Thread(target=self.run)`, `debounce(this.flush)`,
 * `spawn(helper)`. The library runs what it was handed, so each one is a
 * step the route check (`reach.ts`) takes as though it were a call: a helper
 * that calls the head makes the arrow one level high, not wrong. One that
 * reaches nothing of the head's leaves the red standing, as a helper called
 * by name always has (#359's wrong arrows).
 *
 * `handsOnHead` is the head's own name handed on; this is any routine,
 * because the head is very often one step behind the function handed over.
 * #461's blind spot -- a library calling back what a repository's user
 * passed in -- is this shape.
 *
 * A value counts when it is placed exactly as a call of it would be -- a
 * name, a member of `self`, `Type::method` -- at a routine or class of this
 * repository's. A parameter or a local does not: what it holds is not in the
 * text, so a coroutine handed to `asyncio.Task` that way stays a gap. A call
 * written among the arguments is its own site, and a function written there
 * has its calls read as the routine's, so neither is looked inside.
 *
 * `sites` is the routine's own reading, so nothing is placed twice.
 */
export function handedOn(
  side: CallSide,
  routine: string,
  sites: readonly CallSitePlaced[],
): Array<{ file: string; routine: string; line: number }> {
  const outside = new Set<number>();
  for (const site of sites) if (site.file === EXTERNAL_RECEIVER && site.nameAt) outside.add(site.nameAt.start);
  if (outside.size === 0) return [];
  const tree = parseSource(side.source, side.language);
  const bindings = bindingsIn(side.source, side.language);
  if (!tree || !bindings) return [];

  const holders = holdersIn(tree.rootNode);
  const found: Array<{ file: string; routine: string; line: number }> = [];
  const take = (value: Node, holder: Node | undefined, line: number): void => {
    const callee: Callee = value.childCount === 0
      ? NAME_LEAF.test(value.type)
        ? { kind: "bare", name: value.text, nameAt: { start: value.startIndex, end: value.startIndex + value.text.length } }
        : { kind: "computed" }
      : calleeOfNode(value);
    if (callee.kind === "computed") return;
    const placed = placeOf(callee, side, bindings, value, holder);
    if ("why" in placed || placed.file === EXTERNAL_RECEIVER) return;
    const name = placed.as ?? callee.name;
    if (callee.kind !== "bare") {
      const far = placed.file === side.file ? side : side.open?.(placed.file);
      if (!far || !isRoutine(far.source, name, far.language)) return;
    }
    if (!found.some((one) => one.file === placed.file && one.routine === name)) found.push({ file: placed.file, routine: name, line });
  };
  const visit = (node: Node, holder: Node | undefined, line: number): void => {
    if (calleeOf(node) || constructedBy(node)) return;
    if (node.childForFieldName("body") && (parametersOf(node) ?? node.childForFieldName("parameter"))) return;
    if (MEMBER_READ.has(node.type) || node.type === "scoped_identifier") { take(node, holder, line); return; }
    if (node.childCount === 0) { if (node.isNamed) take(node, holder, line); return; }
    const value = node.childForFieldName("value");
    if (value && (node.childForFieldName("name") ?? node.childForFieldName("key"))) { visit(value, holder, line); return; }
    for (let index = 0; index < node.childCount; index += 1) {
      const child = node.child(index);
      if (child?.isNamed) visit(child, holder, line);
    }
  };

  for (const declared of routinesNamed(side.source, routine, side.language).routines) {
    const holder = holders.get(declared.id);
    each(declared, (call) => {
      const callee = calleeOf(call) ?? constructedBy(call);
      if (!callee || callee.kind === "computed") return;
      const at = callee.kind === "through" ? callee.memberAt : callee.nameAt;
      const handed = call.childForFieldName("arguments");
      if (handed && outside.has(at.start)) visit(handed, holder, lineOf(side.source, call.startIndex));
    });
  }
  return found;
}

/**
 * Whether one of the tail's calls runs code the tail's own text does not
 * show (#484), and which way:
 *
 *   - `handed-to-a-runner`: a call to a routine of this repository that calls
 *     one of its own parameters, handed a function -- `runNow(helper)`,
 *     `scheduler(runReactionsHelper)` with `scheduler = f => f()`. What runs
 *     is `helper`, and whatever `helper` reaches the tail reaches.
 *   - `set-at-run-time`: a call to a name the code sets again somewhere else
 *     -- a `let` that a setter replaces, a Python global a function rebinds
 *     through `global`, a member something assigns. What runs is whatever
 *     was put there last, and the declaration the call was placed at is only
 *     the first of those.
 *
 * mobx's `runReactions` does both: `reactionScheduler(runReactionsHelper)`,
 * where the scheduler is `f => f()` and `setReactionScheduler` replaces it.
 * Every call it writes was placed and none reaches `Reaction`, so the check
 * turned a correct arrow round on the strength of `Reaction` calling
 * `runReactions`.
 *
 * Asked only where an accusation is about to be made, and it only ever takes
 * one away: a confirmation never comes from here. The function handed is a
 * routine or a class of this repository's (`handsAFunction`), matched to the
 * parameter the runner calls (`runAsGiven`). Code outside the repository
 * that runs what it is handed is `handedOn`'s, a step for the route check.
 */
export function runsWhatItIsGiven(
  from: CallSide & { routine: string },
  /** Told which call it was, for a measurement to quote. */
  noted?: (call: { line: number; wrote: string; at: string }) => void,
): "handed-to-a-runner" | "set-at-run-time" | undefined {
  const reading = ownBodies(from);
  if (!reading.read) return undefined;
  const placed = new Map<number, CallSitePlaced>();
  for (const body of reading.bodies) {
    for (const site of body.sites) {
      if (site.file === undefined ? site.why === "local-callee" : site.file !== EXTERNAL_RECEIVER) {
        if (site.nameAt) placed.set(site.nameAt.start, site);
      }
    }
  }
  if (placed.size === 0) return undefined;
  const tree = parseSource(from.source, from.language);
  const bindings = bindingsIn(from.source, from.language);
  if (!tree || !bindings) return undefined;
  const holders = holdersIn(tree.rootNode);

  let found: "handed-to-a-runner" | "set-at-run-time" | undefined;
  // A class tail's own code, whole: its routines' calls and the ones outside them (#459).
  for (const routine of ownNodes(from)) {
    const holder = holders.get(routine.id) ?? ownHolder(routine);
    each(routine, (call) => {
      if (found) return;
      const callee = calleeOf(call);
      if (!callee || callee.kind === "computed") return;
      const site = placed.get((callee.kind === "through" ? callee.memberAt : callee.nameAt).start);
      if (!site) return;
      /*
       * A file's own name holding a value, not a routine -- Python's `hook =
       * noop` -- is a call the reader leaves unplaced, and one a function
       * may still rebind through `global`.
       */
      if (!site.file) {
        if (
          callee.kind === "bare" && moduleScope(from.source, from.language)?.has(callee.name, "value") !== undefined
          && meaningOf(callee.name, from, bindings, call, "value").at === "declared" && setAgain(from, callee.name, false)
        ) {
          found = "set-at-run-time";
          noted?.({ line: lineOf(from.source, call.startIndex), wrote: call.text.replace(/\s+/g, " ").slice(0, 80), at: `${from.file}#${callee.name}` });
        }
        return;
      }
      const opened = site.file === from.file ? from : from.open?.(site.file);
      if (!opened) return;
      const far: CallSide = { ...opened, file: site.file };
      const name = site.declaredAs ?? site.name;
      const handed = call.childForFieldName("arguments");
      if (setAgain(far, name, callee.kind !== "bare")) found = "set-at-run-time";
      else if (handed && runAsGiven(far, name, callee.kind !== "bare", handed).some((value) => handsAFunction(value, from, bindings, holder, routine))) {
        found = "handed-to-a-runner";
      }
      if (found) noted?.({ line: lineOf(from.source, call.startIndex), wrote: call.text.replace(/\s+/g, " ").slice(0, 80), at: `${site.file}#${name}` });
    });
    if (found) return found;
  }
  return undefined;
}

/** Assignments, in the three grammars: `x = v`, `x += v`. A declaration (`let x = v`) is not one. */
const ASSIGNS = new Set(["assignment_expression", "augmented_assignment_expression", "assignment", "augmented_assignment", "compound_assignment_expr"]);

/** What a name inside these belongs to: a routine's locals, a class's members -- not the file's own names. */
const OWN_SCOPE = /^(class_definition|class_declaration|class|abstract_class_declaration|class_body|impl_item|trait_item)$/;

/**
 * Whether `far` assigns `name` anywhere after declaring it (#484): as a bare
 * name meaning the file's own binding, or -- for a call written on a
 * receiver -- as a member of anything (`obj.handler = ..`, `self.run = ..`).
 *
 * Python declares a module's names by assigning them, so there the first
 * assignment at the module's top, or a `def` (however many `@overload`s
 * precede it), is the declaration, and it takes another assignment at the
 * top, or one inside a function through `global`, to set it again.
 * TypeScript and Rust declare with `let`, `var`, `static`, which are not
 * assignments. Rust's methods are fixed: a field of the same name is not the
 * method, so the member half is not asked there.
 */
function setAgain(far: CallSide, name: string, member: boolean): boolean {
  if (member && far.language === "rust") return false;
  const tree = parseSource(far.source, far.language);
  const bindings = bindingsIn(far.source, far.language);
  if (!tree || !bindings) return false;
  const python = far.language === "python";
  let top = 0;
  let defined = false;
  let inside = false;
  /*
   * TypeScript's and Rust's lookups answer "declared" for a function's own
   * `let` too, so an assignment inside a function that declares the name
   * itself -- hono's `let handler` in `dispatch` -- is that function's local.
   */
  const declaresHere = (fn: Node) => parametersInOrder(fn, far.language).some((one) => one.name === name) || (() => {
    let found = false;
    each(fn, (inner) => {
      if (!found && (inner.type === "variable_declarator" || inner.type === "let_declaration")
        && (inner.childForFieldName("name") ?? inner.childForFieldName("pattern"))?.text === name) found = true;
    });
    return found;
  })();
  const functions: Node[] = [];
  const visit = (node: Node, nested: boolean): void => {
    if (inside) return;
    if (python && !nested && node.type === "function_definition" && node.childForFieldName("name")?.text === name) defined = true;
    const left = ASSIGNS.has(node.type) ? node.childForFieldName("left") : null;
    if (left && member) {
      const field = MEMBER_READ.has(left.type)
        ? left.childForFieldName("property") ?? left.childForFieldName("attribute") ?? left.childForFieldName("field")
        : null;
      if (field?.text === name) inside = true;
    } else if (left?.type === "identifier" && left.text === name
      && meaningOf(name, far, bindings, left, "value").at === "declared") {
      if (python && !nested) top += 1;
      else if (python || !functions.some(declaresHere)) inside = true;
    }
    const fn = parametersOf(node) !== null;
    if (fn) functions.push(node);
    const entering = nested || fn || OWN_SCOPE.test(node.type);
    for (let index = 0; index < node.childCount; index += 1) {
      const child = node.child(index);
      if (child) visit(child, entering);
    }
    if (fn) functions.pop();
  };
  visit(tree.rootNode, false);
  return inside || top + (defined ? 1 : 0) > 1;
}

/** One parameter of a routine, in order: the name it binds, and whether it takes every argument from there on. */
interface Parameter { name: string; rest: boolean; keywordOnly: boolean }

/** A node's named children. */
function namedKids(node: Node): Node[] {
  const out: Node[] = [];
  for (let index = 0; index < node.childCount; index += 1) {
    const child = node.child(index);
    if (child?.isNamed) out.push(child);
  }
  return out;
}

/** A routine's parameters in the order a call fills them; `self` and `this` are not among them. */
function parametersInOrder(fn: Node, language: Language): Parameter[] {
  const single = fn.childForFieldName("parameter");
  const list = parametersOf(fn);
  const nodes = single && !list ? [single] : list ? namedKids(list) : [];
  const out: Parameter[] = [];
  let keywordOnly = false;
  for (const one of nodes) {
    if (/separator$/.test(one.type)) { keywordOnly ||= one.type === "keyword_separator"; continue; }
    if (one.type === "self_parameter" || one.type === "comment" || one.type === "dictionary_splat_pattern") continue;
    const rest = one.type === "list_splat_pattern" || one.type === "rest_pattern"
      || one.childForFieldName("pattern")?.type === "rest_pattern" || one.type === "variadic_parameter";
    const written = one.type === "identifier" ? one
      : one.childForFieldName("pattern") ?? one.childForFieldName("name")
        ?? namedKids(one).find((child) => /identifier$/.test(child.type));
    const named = written && /identifier$/.test(written.type) ? written
      : written ? namedKids(written).find((child) => /identifier$/.test(child.type)) : undefined;
    if (!named || named.text === "this") continue;
    out.push({ name: named.text, rest, keywordOnly: keywordOnly || language === "python" && one.type === "dictionary_splat_pattern" });
    if (rest && language === "python") keywordOnly = true;
  }
  return out;
}

/**
 * The values a call hands to parameters the routine it calls runs (#484):
 * `runNow(helper)` with `runNow(f) { f() }` hands `helper` to `f`. Every
 * routine of the name in `far` is asked, as anywhere else a name stands for
 * every declaration it has; a routine held in a declaration -- `let s = f =>
 * f()`, Python's `s = lambda f: f()` -- is the function written there.
 *
 * Run means called where the routine stands: `f()`, and in JavaScript
 * `f.call(..)` and `f.apply(..)`, in its own body or a function written in
 * it. Matched by position, by keyword (Python's `f=helper`), and a rest
 * parameter takes every argument from its own place on; a spread argument
 * may fill any. A method's `self` or `cls` is the receiver, not the first
 * argument.
 */
function runAsGiven(far: CallSide, name: string, onReceiver: boolean, handed: Node): Node[] {
  const values: Node[] = [];
  const written = namedKids(handed)
    .filter((one) => one.type !== "comment");
  const positional = written.filter((one) => one.type !== "keyword_argument");
  const spread = positional.findIndex((one) => one.type === "spread_element" || one.type === "list_splat");
  for (const declared of routinesNamed(far.source, name, far.language).routines) {
    const fn = parametersOf(declared) ?? declared.childForFieldName("parameter") ? declared
      : [declared.childForFieldName("value"), declared.childForFieldName("right")]
        .find((one) => one && (parametersOf(one) ?? one.childForFieldName("parameter")));
    if (!fn) continue;
    let parameters = parametersInOrder(fn, far.language);
    if (far.language === "python" && onReceiver && /^(self|cls)$/.test(parameters[0]?.name ?? "")) parameters = parameters.slice(1);
    const names = new Set(parameters.map((one) => one.name));
    const run = new Set<string>();
    each(fn, (node) => {
      const callee = calleeOf(node);
      if (callee?.kind === "bare" && names.has(callee.name)) run.add(callee.name);
      if (callee?.kind === "through" && JAVASCRIPT.has(far.language) && RUNS_A_VALUE.has(callee.name) && names.has(callee.through)) run.add(callee.through);
    });
    parameters.forEach((parameter, index) => {
      if (!run.has(parameter.name)) return;
      for (const one of written) {
        if (one.type === "keyword_argument") {
          const value = one.childForFieldName("value");
          if (one.childForFieldName("name")?.text === parameter.name && value) values.push(value);
        }
      }
      if (parameter.keywordOnly) return;
      if (parameter.rest) values.push(...positional.slice(index));
      else if (positional[index]) values.push(positional[index]!);
      if (spread >= 0 && spread <= index) values.push(positional[spread]!);
    });
  }
  return values;
}

/**
 * Whether a value handed to a call is a function of this repository's
 * (#484): a name or a member read placed, as a call of it would be, at a
 * routine or a class here. A parameter or a local is not: what it holds is
 * whatever the tail's own caller put there, and the backwards reading has
 * never treated calling one directly as a doubt either -- handing it to a
 * runner is the same call one step removed, and stays the same question.
 * Read the way `handedOn` reads arguments:
 * what a call among them returns is its own site, a function written out
 * there -- or written inside the tail and handed by name, as marshmallow's
 * `getter` is -- has its calls read as the routine's, and a keyword's own
 * name is not a value.
 */
function handsAFunction(handed: Node, side: CallSide, bindings: Bindings, holder: Node | undefined, routine: Node): boolean {
  let found = false;
  /** A function written inside the tail: its calls are already read as the tail's own (`callSitesIn`). */
  const writtenHere = (name: string) => routinesNamed(side.source, name, side.language).routines
    .some((one) => one.id !== routine.id && one.startIndex >= routine.startIndex && one.endIndex <= routine.endIndex);
  const take = (value: Node): void => {
    const callee: Callee = value.childCount === 0
      ? NAME_LEAF.test(value.type)
        ? { kind: "bare", name: value.text, nameAt: { start: value.startIndex, end: value.startIndex + value.text.length } }
        : { kind: "computed" }
      : calleeOfNode(value);
    if (callee.kind === "computed") return;
    const placed = placeOf(callee, side, bindings, value, holder);
    if ("why" in placed || placed.file === EXTERNAL_RECEIVER) return;
    const far = placed.file === side.file ? side : side.open?.(placed.file);
    const name = placed.as ?? callee.name;
    if (!far || (placed.file === side.file && writtenHere(name))) return;
    if (isRoutine(far.source, name, far.language) || isTypeName(far.source, name, far.language)) found = true;
  };
  const visit = (node: Node): void => {
    if (found || calleeOf(node) || constructedBy(node)) return;
    if (node.childForFieldName("body") && (parametersOf(node) ?? node.childForFieldName("parameter"))) return;
    if (MEMBER_READ.has(node.type) || node.type === "scoped_identifier") { take(node); return; }
    if (node.childCount === 0) { if (node.isNamed) take(node); return; }
    const value = node.childForFieldName("value");
    if (value && (node.childForFieldName("name") ?? node.childForFieldName("key"))) { visit(value); return; }
    for (let index = 0; index < node.childCount; index += 1) {
      const child = node.child(index);
      if (child?.isNamed) visit(child);
    }
  };
  visit(handed);
  return found;
}

/**
 * Whether a trait an `impl` in `side` names is declared in this repository:
 * written from `crate::`, `self::` or `super::`, declared in the same file, or
 * imported from something `deps-rust.ts` resolved to a file here.
 */
function traitDeclaredHere(side: CallSide, written: string): boolean {
  const segments = written.split("::").map((one) => one.trim()).filter(Boolean);
  const first = segments[0];
  if (!first) return false;
  if (first === "crate" || first === "self" || first === "super") return true;
  if (segments.length === 1 && new RegExp(`\\btrait\\s+${escapeName(first)}${NAME_END}`, "u").test(side.source)) return true;
  const binding = bindingsIn(side.source, side.language)?.imported.get(first);
  if (!binding) return false;
  return side.imports.some((one) => one.specifier === binding.specifier && one.file !== undefined);
}

/**
 * The Rust compiler's bodies for the tail's routine, or `undefined` when it
 * has none to offer or they cannot be trusted (#357).
 *
 * Trusted means one more thing than found: every call the text reading saw
 * in the routine is in them by name. That is the check that the body matched
 * is the routine the board means, and that the build compiled the code the
 * text shows -- a call switched off by a setting `compiledBodiesOf` did not
 * catch, or inlined away, fails it. Calls inside a macro are not in the text
 * reading, so they cannot fail it; that is what the compiler is here to add.
 */
export function compiledBodiesFor(
  from: CallSide & { routine: string },
  /** The head's names: a `#[cfg]` region inside the body that names none of them and holds no macro does not block (#366). */
  heads?: readonly string[],
): CompiledTail | undefined {
  if (from.language !== "rust" || !from.compiled) return undefined;
  /*
   * A struct has no body of its own in rustc's list. Since batch 7 it is read
   * through the bodies of the functions its `impl`s in this file write --
   * when those are the whole of its code: no `impl` of it, or macro naming
   * it, elsewhere in the crate, and nothing about it the text cannot read
   * (`crateNotWhole`, #459's own guard for a red from a struct).
   */
  const typeTail = typeTailOf(from.source, from.language, from.routine);
  if (typeTail && (typeTail.notWhole ?? crateNotWhole(from, typeTail))) return undefined;
  const crate = from.compiled();
  if (!crate) return undefined;
  const reading = typeTail
    ? compiledBodiesOfImpls(crate, from.file, from.source, typeTail.impls, heads)
    : compiledBodiesOf(crate, from.file, from.source, from.routine, heads);
  if (!("bodies" in reading)) return undefined;
  const seen = typeTail ? ownBodies(from) : callSitesIn(from, from.routine);
  if (!seen.read) return undefined;
  // A call written in a switched-off region is one rustc may never have read.
  const unbuilt = (at: number) => reading.unbuilt.some((region) => at >= region.start && at < region.end);
  /*
   * "Exact" (batch 7): every block of every body ends in a terminator this
   * reader knows, and every call the text shows is on a call line of the
   * list or is a value built in place (`Some(x)`, `Kind::A(..)`, a tuple
   * struct). Then the list's call lines are the whole of what the routine
   * calls, and a type none of them names is not called. A rustc that prints
   * calls in another shape fails the first test, and the rule goes quiet.
   */
  /*
   * A block ending in a line this reader does not know may be a call printed
   * in a shape it does not know -- and then a body that makes calls would
   * read as one that makes none. No reader takes the list then.
   */
  if (!reading.bodies.every((compiled) => compiled.listWhole)) return undefined;
  let exact = true;
  for (const body of seen.bodies) {
    if (!typeTail && body.routine !== from.routine) continue;
    for (const site of body.sites) {
      if (site.name === "" || site.why === "macro" || site.inMacro) continue;
      if (site.nameAt && unbuilt(site.nameAt.start)) continue;
      // `ok!(..)` is read as a call to `ok`; what rustc lists is what it expands to.
      if (site.nameAt && from.source[site.nameAt.end] === "!") continue;
      if (!reading.bodies.some((compiled) => compiled.words.has(site.name))) return undefined;
      if (!reading.bodies.some((compiled) => compiled.callWords.has(site.name) || compiled.made.has(site.name))) exact = false;
    }
  }
  return { bodies: reading.bodies, generics: reading.generics, unbuilt: reading.unbuilt, exact };
}

/**
 * The head's call in the compiler's list, as evidence: the first line of the
 * tail's routine that writes the name, which for a call inside a macro is
 * the macro's line (#434).
 */
function listedCall(
  from: CallSide & { routine: string },
  to: CallSide & { names: string[] },
  compiled: CompiledTail,
): CallsEvidence | undefined {
  const crate = from.compiled?.();
  const name = crate ? ownCallIn(crate, compiled.bodies, to) : undefined;
  if (!name) return undefined;
  const pattern = new RegExp(`(?<![\\w$])${escapeName(name)}(?![\\w$])`);
  for (const routine of routinesNamed(from.source, from.routine, "rust").routines) {
    const at = routine.text.search(pattern);
    if (at < 0) continue;
    const line = lineOf(from.source, routine.startIndex + at);
    return { name, inside: from.routine, line, wrote: from.source.split("\n")[line - 1]!.trim() };
  }
  const first = routinesNamed(from.source, from.routine, "rust").routines[0];
  // A struct at the tail (batch 7) has no routine of its name: its declaration's line.
  const line = typeTailOf(from.source, from.language, from.routine)?.line ?? (first ? lineOf(from.source, first.startIndex) : 1);
  return { name, inside: from.routine, line, wrote: `${name}(..), in rustc's call list` };
}

/**
 * Names whose call runs whatever the value holds, under any name: a
 * function's own `call`/`apply`/`bind`, Rust's `Fn` traits, Python's
 * `__call__`.
 */
const RUNS_WHAT_IT_HOLDS = new Set(["call", "apply", "bind", "call_mut", "call_once", "__call__"]);

/**
 * Whether a call through an interface, a trait or an override (#351), or a
 * call on a value nothing could type, is certainly not the head: it runs a
 * routine of the name it calls, the head has none of that name, and nothing
 * in the repository stores the head where a call of another name would find
 * it (`stored.ts`).
 *
 * The rule is the language's, whatever the value turns out to be.
 * `x.save()` looks up `save` on `x`: a method declared `save`, or a function
 * somebody put there under `save` -- `{ save: persist }`, `self.save =
 * persist`, a decorator keeping `persist` -- and every way of putting one
 * there writes `persist` somewhere `stored.ts` reads. In Rust a method call
 * only ever runs a method of that name; a function kept in a field is
 * called as `(x.save)()`, which is not this call.
 *
 * The head has to be routines and nothing else -- a class runs its methods
 * under their own names -- and none of them one the language runs by a name
 * nobody writes: a constructor runs when its class is made, and a Python
 * `__dunder__` when an operator or a builtin wants it. A call *named* like a
 * dunder (`f.__wrapped__()`, `d.__get__(o)`) is the language's own plumbing
 * and can reach anything, and JavaScript's `m.default()` runs whatever a
 * module exported as its default, under any name.
 */
function runsItsOwnName(
  site: CallSitePlaced,
  from: CallSide,
  to: CallSide & { names: string[] },
): boolean {
  if (!from.runsUnderAnotherName || !site.name) return false;
  const plain = (name: string) => name.replace(/^(#|r#)/, "");
  const called = plain(site.name);
  if (RUNS_WHAT_IT_HOLDS.has(called) || /^__\w+__$/.test(called)) return false;
  if (called === "default" && JAVASCRIPT.has(from.language)) return false;
  const runsAs = [called, ...(site.declaredAs ? [plain(site.declaredAs)] : [])];
  if (to.names.length === 0) return false;
  for (const name of to.names) {
    const head = plain(name);
    if (runsAs.includes(head) || head === "constructor" || /^__\w+__$/.test(head)) return false;
    // A type at the head runs under the names it declares (class-calls research 2026-11, rule 1).
    if (isTypeName(to.source, name, to.language)) {
      if (!typeCannotRun(site, from, to, name, runsAs)) return false;
      continue;
    }
    if (!isRoutine(to.source, name, to.language)) return false;
    if (rustNamesWhatRuns(site, from, to, called)) continue;
    if (from.runsUnderAnotherName(head, onlyAMethod(to.source, to.language, name), to.language)) return false;
  }
  return true;
}

/**
 * Whether a Rust call's own name is the name of what it runs, wherever the
 * head is written as a value (calls research, 2026-11).
 *
 * In every language here a function can be stored under another name, and
 * `x.save()` then runs it. Not in Rust: `value.save(..)` is method-call
 * syntax and runs a method declared `save`, inherent or a trait's; a function
 * kept in a field is called `(value.save)(..)`, and a closure in a variable
 * `f(..)`, neither of which is this call. So a head named as a value all over
 * the repository -- handed to `map`, kept in a table -- is still not what
 * `x.search()` runs, and one such mention used to keep every method call in
 * the tail a doubt.
 *
 * `Type::save(..)` runs a function declared `save` too, with two ways round
 * it that keep the old question: a `use .. as save` somewhere, and a constant
 * holding a function, which is written like one (`HANDLER(..)`).
 */
function rustNamesWhatRuns(site: CallSitePlaced, from: CallSide, to: CallSide & { names: string[] }, called: string): boolean {
  if (from.language !== "rust" || to.language !== "rust" || !site.passes) return false;
  if (site.passes.written === "dot") return true;
  if (site.passes.written !== "path" || CONSTANT_NAME.test(called)) return false;
  const stored = storedFor(from, to);
  return stored !== undefined && !stored.some((one) => one.how === "renamed" || one.how === "unread");
}

/* ------------------------------------------------------------------ a type at the head (class-calls research 2026-11) */

/**
 * Whether a type may declare a name: `declares` when it, or a base this
 * repository writes, does; `unknown` when part of it could not be read.
 * `routines`: the names of the routines its own code writes.
 */
type MayDeclare = { declares: boolean; routines: string[] } | { unknown: string };
type TypeSide = { file: string; source: string; language: Language; imports: CallSide["imports"]; open?: CallSide["open"] };

/** Methods each std derive writes. */
const STD_DERIVE_METHODS: Record<string, string[]> = {
  Clone: ["clone", "clone_from"], PartialEq: ["eq", "ne"], Eq: [], PartialOrd: ["partial_cmp", "lt", "le", "gt", "ge"],
  Ord: ["cmp", "max", "min", "clamp"], Hash: ["hash", "hash_slice"], Default: ["default"], Debug: ["fmt"], Copy: [],
};

/** The declarations of a type named `type` in a tree: a class, an interface, a struct, an enum, a trait -- and each Rust `impl` of it. */
function typeDeclNodes(tree: Tree, type: string): { declarations: Node[]; impls: Node[] } {
  const declarations: Node[] = [];
  const impls: Node[] = [];
  each(tree.rootNode, (node) => {
    if (node.type === "impl_item") { if (implTypeName(node) === type) impls.push(node); return; }
    if (declarationName(node)?.text !== type || parametersOf(node) || node.childForFieldName("value") || node.childForFieldName("right")) return;
    if (/expression$|^generic_type$|^type_identifier$/.test(node.type)) return;
    if (/^(struct_item|enum_item|union_item|trait_item)$/.test(node.type) || node.childForFieldName("body")) {
      // Not a member of another type that happens to share the name (an enum's variant, a field).
      if (node.type === "enum_variant" || node.type === "field_declaration") return;
      declarations.push(node);
    }
  });
  return { declarations, impls };
}

/** The names of the routines written inside these nodes (not a property: reading one is not handing it on). */
function typeRoutineNames(nodes: Node[]): string[] {
  const names = new Set<string>();
  for (const node of nodes) {
    each(node, (inner) => {
      if (inner.id === node.id) return;
      const value = inner.childForFieldName("value") ?? inner.childForFieldName("right");
      if (!(parametersOf(inner) ?? (value ? parametersOf(value) : null))) return;
      const named = declarationName(inner) ?? inner.childForFieldName("name") ?? inner.childForFieldName("left");
      if (!named || named.childCount !== 0) return;
      // A property is read, not handed on: `x.transport` is a call of the getter, never a store of it.
      const holder = parentOf(inner);
      const decorators = [
        ...namedKids(inner).filter((one) => one.type === "decorator"),
        ...(holder?.type === "decorated_definition" ? namedKids(holder).filter((one) => one.type === "decorator") : []),
      ];
      if (decorators.some((one) => /^@\s*((functools\.)?cached_property|property|\w+\.(setter|getter|deleter))\b/.test(one.text.trim()))) return;
      let accessor = false;
      for (let index = 0; index < inner.childCount; index += 1) {
        const child = inner.child(index);
        if (child && !child.isNamed && (child.type === "get" || child.type === "set")) accessor = true;
      }
      if (accessor) return;
      names.add(named.text);
    });
  }
  return [...names];
}

/**
 * The names a type declares, read where a declaration writes one: a member of the class body
 * (a method, a field, a property, a signature, a Python class-level name), `self.x = ..` / `this.x = ..` anywhere
 * inside it, a constructor's parameters (TypeScript writes fields there), in Rust every function, constant and
 * type of an `impl` or a trait. `undefined` when a member is written under a name that is not in the text:
 * `setattr(self, name, ..)`, `self.__dict__`, `this[key] = ..`, `Object.defineProperty(this, ..)`, a computed key.
 */
function declaredMemberNames(nodes: Node[], language: Language): Set<string> | undefined {
  const names = new Set<string>();
  let dynamic = false;
  // `this`, `self`, `cls`, and the same behind a cast or brackets: `(this as any)`, `(<any>this)`.
  const own = /^\(*\s*(?:<[^>]+>\s*)?(?:self|this|cls)(?:\s+as\s+[^)]+)?\s*\)*$/;
  const walk = (node: Node, inRoutine: boolean, top: boolean): void => {
    if (dynamic) return;
    const routine = !top && (parametersOf(node) !== null || parametersOf(node.childForFieldName("value") ?? node.childForFieldName("right")) !== null);
    if (!inRoutine) {
      const named = declarationName(node) ?? node.childForFieldName("name") ?? (ASSIGNS.has(node.type) || node.type === "assignment" ? node.childForFieldName("left") : null);
      if (!top && named) {
        if (named.childCount === 0) names.add(named.text.replace(/^(#|r#)/, ""));
        else if (named.type === "computed_property_name") { dynamic = true; return; }
        else if (/string/.test(named.type)) names.add(named.text.replace(/^['"`]|['"`]$/g, ""));
      }
      // A constructor's parameters: `constructor(private store: Store)` declares `store`.
      if (routine && (named?.text === "constructor")) {
        const list = node.childForFieldName("parameters");
        if (list) each(list, (leaf) => { if (leaf.childCount === 0 && /identifier$/.test(leaf.type)) names.add(leaf.text); });
      }
    }
    // `self.x = ..`, `this.x = ..`, `self.x: T = ..` anywhere inside.
    if (ASSIGNS.has(node.type) || node.type === "assignment") {
      const left = node.childForFieldName("left");
      const object = left?.childForFieldName("object");
      const member = left?.childForFieldName("attribute") ?? left?.childForFieldName("property");
      if (left && object && own.test(object.text)) {
        if (member && member.childCount === 0) names.add(member.text.replace(/^#/, ""));
        else dynamic = true;
      }
      // `self.a, self.b = ..`
      if (left && !object) each(left, (inner) => {
        const o = inner.childForFieldName("object");
        const m = inner.childForFieldName("attribute") ?? inner.childForFieldName("property");
        if (o && m && own.test(o.text) && m.childCount === 0) names.add(m.text.replace(/^#/, ""));
        if (inner.type === "subscript" || inner.type === "subscript_expression") {
          const held = inner.childForFieldName("value") ?? inner.childForFieldName("object");
          if (held && own.test(held.text)) dynamic = true;
        }
      });
      if (left && (left.type === "subscript" || left.type === "subscript_expression")) {
        const held = left.childForFieldName("value") ?? left.childForFieldName("object");
        if (held && (own.test(held.text) || /^(self|cls)\.__dict__$/.test(held.text))) dynamic = true;
      }
    }
    const callee = node.childForFieldName("arguments") ? node.childForFieldName("function") : null;
    if (callee) {
      const first = namedKids(node.childForFieldName("arguments")!)[0];
      if (/^(setattr|Object\.defineProperty|Object\.defineProperties|Object\.assign|Reflect\.defineProperty|Reflect\.set)$/.test(callee.text.replace(/\s+/g, ""))
        && first && (own.test(first.text) || /^(this|self|cls)\./.test(first.text) || /prototype/.test(first.text))) dynamic = true;
      if (/^(self|cls)\.__dict__\.(update|setdefault|__setitem__)$/.test(callee.text.replace(/\s+/g, "")) || /^(vars|globals|locals)$/.test(callee.text)) dynamic = true;
    }
    for (let index = 0; index < node.childCount; index += 1) {
      const child = node.child(index);
      if (child) walk(child, inRoutine || routine, false);
    }
  };
  for (const node of nodes) {
    if (language === "rust") {
      // The items an `impl` or a trait writes: functions, constants, types. A macro written where an item goes may write more.
      const body = node.childForFieldName("body");
      for (const item of body ? namedKids(body) : []) {
        if (item.type === "macro_invocation") { dynamic = true; continue; }
        const named = item.childForFieldName("name");
        if (named && /^(function_item|function_signature_item|const_item|associated_type|type_item)$/.test(item.type)) names.add(named.text.replace(/^r#/, ""));
      }
      continue;
    }
    walk(node, false, true);
  }
  return dynamic ? undefined : names;
}

/** What an interface extends, as names. */
function interfaceBases(declaration: Node): BaseRead[] {
  const out: BaseRead[] = [];
  for (const clause of namedKids(declaration)) {
    if (clause.type !== "extends_type_clause") continue;
    for (const one of namedKids(clause)) {
      const held = one.childForFieldName("name") ?? one;
      if (held.childCount === 0) out.push({ kind: "local", name: held.text });
      else if (one.type === "nested_type_identifier" || held.type === "nested_type_identifier") out.push({ kind: "name", name: held.text });
      else if (one.type === "type_arguments") continue;
      else out.push({ kind: "other" });
    }
  }
  return out;
}

/** A crate's files: rustc's list of its modules, or every `.rs` file of its package. */
type CrateFiles = ReadonlySet<string> | readonly string[];

function hasFile(files: CrateFiles, file: string): boolean {
  return "has" in files ? files.has(file) : files.includes(file);
}

/**
 * Whether a type declares anything called `called`, itself or through a base
 * this repository declares (owner decision 1, 2026-11-27: a method a class
 * only inherits from a library is the library's). Exact member names
 * (`declaredMemberNames`), not every word the type's code writes: a class
 * whose own method calls `x.walk()` declares no `walk`. `unknown` when part of
 * the type could not be read: a base nothing places, a base built by a call,
 * a Rust crate with no file list, a macro or a derive that may write members,
 * a member written under a computed name.
 */
function typeMayDeclare(
  to: TypeSide, type: string, called: string[],
  crateFiles: (() => CrateFiles | undefined) | undefined,
  depth = 0, seen = new Set<string>(),
): MayDeclare {
  const key = `${to.file}\u0000${type}`;
  if (seen.has(key)) return { declares: false, routines: [] };
  seen.add(key);
  if (depth > 6) return { unknown: "deep" };
  const tree = parseSource(to.source, to.language);
  if (!tree) return { unknown: "unparsed" };
  const { declarations, impls } = typeDeclNodes(tree, type);
  if (declarations.length === 0) return { unknown: "not-declared" };
  const bindings = bindingsIn(to.source, to.language);
  if (!bindings) return { unknown: "unparsed" };
  const code = codeOnly(to.source, to.language);
  const textOf = (node: Node) => code.slice(node.startIndex, node.endIndex);
  const own = [...declarations, ...impls];
  if (own.some((node) => incomplete(node))) return { unknown: "incomplete" };
  const routines = typeRoutineNames(own);
  const members = declaredMemberNames(own, to.language);
  if (!members) return { unknown: "computed-member" };
  if (called.some((one) => members.has(one.replace(/^(#|r#)/, "")))) return { declares: true, routines };
  // A hook that answers for any name.
  // Or a value of the class that is itself called, or handed out by a descriptor: `holder.validate(x)` with `validate = Validator()`.
  if (to.language === "python" && own.some((node) => /\b__(getattr(ibute)?|call|get)__\b/.test(textOf(node)))) return { declares: true, routines };
  if (JAVASCRIPT.has(to.language) && own.some((node) => /\bnew\s+Proxy\b|\[\s*\w+\s*:\s*string\s*\]\s*:/.test(textOf(node)))) return { declares: true, routines };

  if (to.language === "rust") {
    for (const item of declarations) {
      // Attributes before the item: std derives write known methods; anything else may write any.
      const siblings = namedKids(parentOf(item) ?? item);
      for (let at = siblings.findIndex((one) => one.id === item.id) - 1; at >= 0; at -= 1) {
        const before = siblings[at]!;
        if (before.type !== "attribute_item") { if (/comment/.test(before.type)) continue; break; }
        const inner = namedKids(before)[0];
        const attribute = inner ? firstNamed(inner) : undefined;
        if (!inner || !attribute) return { unknown: "attribute" };
        if (attribute.text === "derive") {
          const list = namedKids(inner).find((one) => one.type === "token_tree");
          for (const one of list ? namedKids(list).map((each_) => each_.text.split("::").pop()!) : []) {
            const methods = STD_DERIVE_METHODS[one];
            if (!methods) return { unknown: `derive ${one}` };
            if (methods.some((method) => called.includes(method))) return { declares: true, routines };
          }
          continue;
        }
        if (!INERT_RUST_ATTRIBUTES.test(attribute.text)) return { unknown: `attribute ${attribute.text}` };
      }
    }
    if (itemMacroNames(tree.rootNode, type)) return { unknown: "macro-impl" };
    if (declarations.some((one) => one.type === "trait_item")) return { declares: false, routines };
    const files = crateFiles?.();
    if (!files || !hasFile(files, to.file) || !to.open) return { unknown: "no-crate-list" };
    const index = crateImplsOf(files, to);
    if (index.unread) return { unknown: "crate-file-unread" };
    if (index.macroImpl.has(type)) return { unknown: "macro-impl" };
    const typeWord = wholeName(type);
    if (index.itemMacros.some((text) => typeWord.test(text))) return { unknown: "macro-impl" };
    routines.push(...(index.routines.get(type) ?? []));
    if (called.some((one) => index.members.get(type)?.has(one.replace(/^r#/, "")) ?? false)) return { declares: true, routines };
    return { declares: false, routines };
  }

  // A member set on the class from outside it, in this file: `C.prototype.walk = ..`, `setattr(C, ..)`.
  if (setFromOutside(tree.rootNode, declarations, type, to.language)) return { unknown: "set-from-outside" };
  // The bases, wherever this repository declares them.
  for (const declaration of declarations) {
    const bases = declaration.type === "interface_declaration" ? interfaceBases(declaration) : basesOf(declaration, to.language);
    for (const base of bases) {
      if (base.kind === "plain") continue;
      if (base.kind === "other") {
        // Python's `metaclass=M` is not a base: its methods are the class object's, not a value's.
        const list = declaration.childForFieldName("superclasses");
        const computed = list ? namedKids(list).some((one) => !(one.childForFieldName("name") && one.childForFieldName("value"))
          && !/comment/.test(one.type) && one.childCount !== 0 && !one.childForFieldName("attribute") && one.type !== "subscript") : true;
        if (computed) return { unknown: "computed-base" };
        continue;
      }
      const root = base.name.split(".")[0]!;
      const last = base.name.split(".").pop()!;
      if (base.kind === "local" && typeDeclNodes(tree, base.name).declarations.length > 0) {
        const up = typeMayDeclare(to, base.name, called, crateFiles, depth + 1, seen);
        if ("unknown" in up) return up;
        if (up.declares) return { declares: true, routines };
        continue;
      }
      const imported = bindings.imported.get(root);
      if (!imported) {
        if (base.kind === "local" && !bindings.local.has(root) && providedByLanguage(root, to.language)) continue;
        if (harmlessBase(base.name, to.language, bindings)) continue;
        return { unknown: `base ${base.name}` };
      }
      if (harmlessBase(base.name, to.language, bindings)) continue;
      const where = filesFor(imported.specifier, to.imports);
      if (where.library) continue;
      if (!where.known || where.files.size === 0 || !to.open) return { unknown: `base ${base.name} unplaced` };
      let found = false;
      for (const file of where.files) {
        const opened = to.open(file);
        if (!opened) return { unknown: `base ${base.name} unread` };
        const there: TypeSide = { file, source: opened.source, language: opened.language, imports: opened.imports, open: to.open };
        const far = base.kind === "name" ? last : imported.name ?? last;
        const up = typeMayDeclare(there, far, called, crateFiles, depth + 1, seen);
        if ("unknown" in up) { if (up.unknown === "not-declared") continue; return up; }
        found = true;
        if (up.declares) return { declares: true, routines };
      }
      if (!found) return { unknown: `base ${base.name} not found` };
    }
  }
  return { declares: false, routines };
}

const mayDeclare_ = new WeakMap<object, Map<string, MayDeclare>>();

/** How many routines a class or struct at the tail writes in this file, or `undefined` when it is not read as one. */
export function typeTailRoutineCount(source: string, language: Language, name: string): number | undefined {
  return typeTailOf(source, language, name)?.routines.length;
}

/**
 * Where the product keeps the class itself as a value, so
 * that a call of another name could be making one: assigned, put in a
 * literal, handed to a call, returned. Not a mention that only names it: a
 * base in a class header, `isinstance(x, C)`, `x instanceof C`, `except C`,
 * `C.member`, `C::path`, a subscript's index. `undefined` when nowhere.
 */
function classKept(from: CallSide, to: CallSide, type: string, readByName = false): string | undefined {
  const findings = from.storedFindings?.(type, false, to.language);
  if (!findings) return "no-index";
  const judged = new Map<string, boolean>();
  for (const one of findings) {
    if (readByName && one.how === "renamed" && reexportsUnderItsName(from, to, one, type)) continue;
    if (readByName && one.how === "decorated" && decoratedOnlyByGenerators(from, to, one, type)) continue;
    if (one.how !== "value" && one.how !== "by-name") return `${one.how}@${one.file}:${one.line}`;
    const key = `${one.file}:${one.line}`;
    let harmless = judged.get(key);
    if (harmless === undefined) {
      const side = one.file === from.file ? from : one.file === to.file ? to : from.open?.(one.file);
      harmless = side ? onlyNamesTheClass(side.source, side.language, type, one.line) : false;
      judged.set(key, harmless);
    }
    if (!harmless) return `${one.how}@${key}`;
  }
  return undefined;
}

/**
 * Whether the product keeps the class itself somewhere as a value
 * (`classKept`), for `@builds` read by name (batch 8, `constructs.ts`).
 * `from` must carry `storedFindings`; without them the answer is yes.
 */
export function classKeptAnywhere(from: CallSide, to: CallSide, type: string): boolean {
  return classKept(from, to, type, true) !== undefined;
}

/**
 * Whether a `renamed` finding is the name passed on under itself, `from .a
 * import Widget as Widget` -- the spelling a package writes to re-export a
 * name, which gives it no other name.
 */
function reexportsUnderItsName(from: CallSide, to: CallSide, one: { file: string; line: number }, type: string): boolean {
  const side = one.file === from.file ? from : one.file === to.file ? to : from.open?.(one.file);
  const text = side?.source.split("\n")[one.line - 1] ?? "";
  const word = escapeName(type);
  const renamed = new RegExp(`(?<![\\w$])${word}\\s+as\\s+(?!${word}(?![\\w$]))`);
  return new RegExp(`(?<![\\w$])${word}\\s+as\\s+${word}(?![\\w$])`).test(text) && !renamed.test(text);
}

/**
 * Whether a `decorated` finding is the class handed only to decorators that
 * write its methods from its fields (`CODE_FROM_FIELDS`: `@dataclass`,
 * `@attrs.define`, `typing.final`): each hands back the class it was given
 * and keeps it nowhere.
 */
function decoratedOnlyByGenerators(from: CallSide, to: CallSide, one: { file: string; line: number }, type: string): boolean {
  const side = one.file === from.file ? from : one.file === to.file ? to : from.open?.(one.file);
  if (!side || side.language !== "python") return false;
  const tree = parseSource(side.source, side.language);
  const bindings = bindingsIn(side.source, side.language);
  if (!tree || !bindings) return false;
  let found: Node | undefined;
  let other = false;
  each(tree.rootNode, (node) => {
    if (node.type !== "class_definition" || node.childForFieldName("name")?.text !== type) return;
    if (found) other = true;
    found = node;
  });
  if (!found || other) return false;
  // The finding is this class's own decorator line, not the class used as a decorator somewhere else.
  const declaredAt = lineOf(side.source, found.startIndex);
  const written = (side.source.split("\n")[one.line - 1] ?? "").trim();
  if (one.line > declaredAt || declaredAt - one.line > 8 || !/^(@|class\s)/.test(written)) return false;
  return undecorated(found, side.language, bindings);
}

/** Whether every mention of `type` on this 1-based line only names the class and does not hand the class itself on. */
const namesOnly_ = new WeakMap<Tree, Map<string, Map<number, boolean>>>();

function onlyNamesTheClass(source: string, language: Language, type: string, line: number): boolean {
  const tree = parseSource(source, language);
  if (!tree) return false;
  const known = namesOnly_.get(tree) ?? new Map<string, Map<number, boolean>>();
  namesOnly_.set(tree, known);
  let lines = known.get(type);
  if (!lines) {
    lines = linesOnlyNaming(tree, source, language, type);
    known.set(type, lines);
  }
  return lines.get(line) ?? false;
}

/**
 * Per 1-based line of this tree that mentions `type`, whether every mention
 * there only names the class (`onlyNamesTheClass`). One walk per tree and
 * type, into the parts of the tree that hold a mention: asked once per
 * stored finding of every arrow, a walk per question was most of a Rust
 * referee's time.
 */
function linesOnlyNaming(tree: Tree, source: string, language: Language, type: string): Map<number, boolean> {
  const lines = new Map<number, boolean>();
  const at: number[] = [];
  for (const match of source.matchAll(new RegExp(`(?<![\\w$])${escapeName(type)}(?![\\w$])`, "g"))) at.push(match.index!);
  if (at.length === 0) return lines;
  const holds = (node: Node): boolean => {
    let low = 0;
    let high = at.length;
    while (low < high) { const mid = (low + high) >> 1; if (at[mid]! < node.startIndex) low = mid + 1; else high = mid; }
    return low < at.length && at[low]! < node.endIndex;
  };
  const breaks: number[] = [];
  for (let index = source.indexOf("\n"); index !== -1; index = source.indexOf("\n", index + 1)) breaks.push(index);
  // 1-based: one more than the newlines before it.
  const lineAt = (index: number): number => {
    let low = 0;
    let high = breaks.length;
    while (low < high) { const mid = (low + high) >> 1; if (breaks[mid]! < index) low = mid + 1; else high = mid; }
    return low + 1;
  };
  const stack: Node[] = [];
  const fieldIs = (parent: Node, field: string, node: Node) => parent.childForFieldName(field)?.id === node.id;
  const judge = (leaf: Node): boolean => {
    const parent = stack[stack.length - 1];
    if (!parent) return false;
    // `C.member`, `C::path`: reading something of the class.
    if (fieldIs(parent, "object", leaf) || fieldIs(parent, "path", leaf)) return true;
    if (language === "rust" && (parent.type === "scoped_identifier" || parent.type === "scoped_type_identifier")) return true;
    for (let at = stack.length - 1; at >= 0; at -= 1) {
      const up = stack[at]!;
      const below = at + 1 < stack.length ? stack[at + 1]! : leaf;
      // A base in a class header.
      if (/^(class_heritage|extends_clause|implements_clause|extends_type_clause)$/.test(up.type)) return true;
      if (up.childForFieldName("superclasses")?.id === below.id) return true;
      // A subscript's index: `Iterable[C]`, `table[C]`.
      if (up.type === "subscript" && !fieldIs(up, "value", below)) return true;
      // `isinstance(x, C)`, `issubclass(x, C)`.
      if (up.childForFieldName("arguments")?.id === below.id && /^(isinstance|issubclass)$/.test(up.childForFieldName("function")?.text ?? "")) return true;
      // `x instanceof C`.
      if (up.type === "binary_expression" && up.childForFieldName("operator")?.type === "instanceof") return true;
      if (up.type === "except_clause" || up.type === "raise_statement") {
        // `except C:` names it; `raise C` makes one, which is not keeping it.
        if (!parametersOf(below) && below.type !== "block") return true;
      }
      if (/^(type_annotation|type_arguments|type_query|generic_type|type_alias_declaration)$/.test(up.type)) return true;
      // A Python annotation, written as a name or as a string: `x: "C"`, `-> C`.
      if (up.childForFieldName("type")?.id === below.id || up.childForFieldName("return_type")?.id === below.id) return true;
      // Stop at a statement: nothing above it changes what this mention is.
      if (/statement$|declaration$|definition$|_item$/.test(up.type) && up.type !== "expression_statement") break;
    }
    return false;
  };
  const visit = (node: Node): void => {
    if (!holds(node)) return;
    if (node.childCount === 0) {
      if (node.text === type && /identifier$|string_content|string_fragment/.test(node.type)) {
        const line = lineAt(node.startIndex);
        lines.set(line, (lines.get(line) ?? true) && judge(node));
      }
      return;
    }
    stack.push(node);
    for (let index = 0; index < node.childCount; index += 1) { const child = node.child(index); if (child) visit(child); }
    stack.pop();
  };
  visit(tree.rootNode);
  return lines;
}

/**
 * Whether a call that runs a routine of the name it calls
 * (`runsAs`) cannot be anything the type `type` declares, and cannot create
 * one: the type declares nothing of that name, itself or through a base of
 * this repository; the type is not kept under another name; none of its
 * routines is.
 */
function typeCannotRun(
  site: CallSitePlaced, from: CallSide, to: CallSide & { names: string[] }, type: string, runsAs: string[],
): boolean {
  const crate = (): CrateFiles | undefined => from.compiled?.()?.files ?? from.packageFiles?.();
  // Kept per reading (one tail, one pass): what a type declares depends on other files of its repository too.
  const known = mayDeclare_.get(from) ?? new Map<string, MayDeclare>();
  mayDeclare_.set(from, known);
  const cacheKey = `${to.file}\u0000${type}\u0000${runsAs.join("\u0000")}`;
  const may = known.get(cacheKey) ?? typeMayDeclare(to, type, runsAs, crate);
  known.set(cacheKey, may);
  if ("unknown" in may || may.declares) return false;
  // Rust: `x.walk()` runs a method declared `walk`; a struct declares none, so it is not one of the type's.
  if (from.language === "rust" && to.language === "rust" && site.passes?.written === "dot") {
    classNamesRuledOut.count += 1;
    return true;
  }
  if (from.language === "rust" && to.language === "rust" && site.passes?.written !== "path") return false;
  const tree = parseSource(to.source, to.language);
  const isShape = tree ? typeDeclNodes(tree, type).declarations.every((one) => /^(interface_declaration|trait_item)$/.test(one.type)) : false;
  if (!isShape) {
    // The class itself kept under another name: `{ make: Widget }`, `response_class = Response`.
    if (classKept(from, to, type)) return false;
    // One of its methods kept under another name: `timer.on_fire = self.run`.
    if (from.language !== "rust") {
      for (const routine of may.routines) {
        if (routine === "constructor" || DUNDER.test(routine)) continue;
        if (from.runsUnderAnotherName!(routine, true, to.language)) return false;
      }
    }
  }
  classNamesRuledOut.count += 1;
  return true;
}

/**
 * How many calls `typeCannotRun` has ruled out, ever. `drift.ts` compares it
 * before and after one reading to tell a reading that rested on the name test:
 * such a reading still has questions for a compiler, whatever reason it shows.
 */
export const classNamesRuledOut = { count: 0 };

/** Whether every routine of this name in the file is a method of a class, an `impl` or a trait. */
function onlyAMethod(source: string, language: Language, name: string): boolean {
  const tree = parseSource(source, language);
  if (!tree) return false;
  const holders = holdersIn(tree.rootNode);
  const routines = routinesNamed(source, name, language).routines
    .filter((node) => parametersOf(node) ?? parametersOf(node.childForFieldName("value")));
  return routines.length > 0 && routines.every((node) => {
    const holder = holders.get(node.id);
    return holder !== undefined && /class|impl_item|trait_item/.test(holder.type);
  });
}

/* ------------------------------------------ could this call run the head? */

/*
 * A call nobody can place used to keep the whole arrow quiet (#324's walls).
 * The question a wrong arrow needs answered is smaller than "where does this
 * call go?": only whether it can be the head at all. The language answers
 * that far more often, and none of its answers depends on how the head
 * travelled through the program (calls research, 2026-11):
 *
 *   name    `x.save()` runs something called `save`, or something stored
 *           under that name (#351, #507: `runsItsOwnName`); in Rust nothing
 *           is stored under a method's name at all
 *   shape   a call that passes arguments the head cannot take is not a call
 *           of it: Python raises, Rust does not compile (`misfits`)
 *   made    `new Session()` runs Session's constructor, and a plain method
 *           of Session only if the constructor calls it, which is a step
 *           (`madeNotCalled`)
 *   macro   a `macro_rules!` of the repository runs what its template and
 *           its arguments write (`macroNeverRuns`)
 *
 * `ruledOut` is where they are asked, of one call at a time, by the forward
 * reading, the closed reading and a class tail's alike. A red that rests on
 * one waits for the compilers like any other (`ruledOutAt`, `drift.ts`).
 *
 * What stays a doubt, on purpose: a call that fits the head, a function with
 * no name that calls the head and fits the call (it is what runs under the
 * other name, so it is put to the same test), a decorated head, `*args`, and
 * every call in a language whose calls take any number of arguments.
 */

/**
 * What one call passes, read where the call is read (`callSitesIn`).
 *
 * The count is the text's own: a spread, a tagged template or a `.call` /
 * `.apply` hides it, and `open` says so rather than guessing.
 */
export interface CallPasses {
  /** Positional arguments written. */
  count: number;
  /** Keyword arguments written, by name: Python's `f(key=1)`. */
  keywords: string[];
  /** The count is not in the text: `f(*xs)`, `f(**kw)`, `f(...xs)`, a tagged template, `f.call(self, x)`. */
  open: boolean;
  /** Written with `new`. */
  made: boolean;
  /** How the callee is written: `x.m(..)`, `T::m(..)`, or anything else -- a bare name, a value. */
  written: "dot" | "path" | "other";
  /**
   * The call is written among another call's arguments, or inside a JSX tag:
   * what it hands back goes straight to code that may run anything on it.
   */
  handed: boolean;
}

/** Tokens a grammar writes in front of an argument that stands for any number of them. */
const SPREADS = new Set(["*", "**", "..."]);

function passesOf(call: Node, side: { source: string; language: Language }): CallPasses | undefined {
  const made = call.childForFieldName("constructor");
  const written = made ?? (call.childForFieldName("arguments") ? call.childForFieldName("function") : null);
  if (!written) return undefined;
  let callee = unwrapped(written.type === "await_expression" ? firstNamed(written) ?? written : written);
  // Rust's `f::<T>(..)`: the callee is under the type arguments.
  for (let inner = callee.childForFieldName("function"); inner && !callee.childForFieldName("arguments"); inner = callee.childForFieldName("function")) {
    callee = inner;
  }
  let how: CallPasses["written"] = "other";
  for (const part of children(callee)) {
    if (part.isNamed) continue;
    if (part.type === "." || part.type === "?.") how = "dot";
    else if (part.type === "::") how = "path";
  }
  // Up to the function the call is written in: is it an argument of another call on the way?
  let handed = false;
  let below = call;
  for (const above of enclosing(side.source, side.language, call)) {
    if (writtenOnTheSpot(above) || (parametersOf(above) && above.childForFieldName("body"))) break;
    if (above.childForFieldName("arguments")?.id === below.id || /^jsx_/.test(above.type)) { handed = true; break; }
    below = above;
  }
  const passes: CallPasses = { count: 0, keywords: [], open: false, made: made !== null, written: how, handed };
  /*
   * `f.call(self, a)`, `f.apply(self, args)`, Rust's `f.call((a,))`: what runs
   * is `f`, with arguments that are not the ones written here.
   */
  const member = callee.childForFieldName("property") ?? callee.childForFieldName("field") ?? callee.childForFieldName("attribute");
  if (member && RUNS_WHAT_IT_HOLDS.has(member.text)) {
    passes.open = true;
    return passes;
  }
  const list = call.childForFieldName("arguments");
  if (!list) return passes;
  // A tagged template, a macro's tokens: no list of arguments to count.
  if (list.child(0)?.type !== "(") { passes.open = true; return passes; }
  // Python's `f(x for x in xs)`: one argument, the generator.
  if (list.childForFieldName("body")) { passes.count = 1; return passes; }
  for (const one of namedKids(list)) {
    if (/comment/.test(one.type)) continue;
    const name = one.childForFieldName("name");
    if (name && one.childForFieldName("value")) passes.keywords.push(name.text);
    else if (SPREADS.has(one.child(0)?.type ?? "") || one.type === "attribute_item") passes.open = true;
    else passes.count += 1;
  }
  return passes;
}

/** What a routine's parameter list takes. */
interface Takes {
  /** The parameters a positional argument fills, in order, without the receiver; the first `required` have no default. */
  names: string[];
  required: number;
  /** Any number more: Python's `*args`, a C variadic. */
  rest: boolean;
  /** Python's keyword-only parameters, and those among them with no default. */
  keywordOnly: string[];
  keywordRequired: string[];
  /** Python's `**kwargs`. */
  anyKeyword: boolean;
  /**
   * The routine is a method: Rust's `self`, which is one more argument when
   * it is called by its path (`Type::run(value, ..)`); in Python a routine
   * written in a class, or whose first parameter is named `self` or `cls`,
   * which is filled by the instance it is reached through.
   */
  receiver: boolean;
}

/**
 * A parameter list, read by its fields. `undefined` for any shape this does
 * not recognise -- a pattern in place of a name -- so that an unread list is
 * never a reason to rule a call out (docs/reading-a-grammar.md).
 *
 * `list` is `null` for a Python `lambda: ..`, which takes nothing.
 */
function takesOf(list: Node | null, language: Language): Takes | undefined {
  const takes: Takes = { names: [], required: 0, rest: false, keywordOnly: [], keywordRequired: [], anyKeyword: false, receiver: false };
  if (!list) return takes;
  // One name, no brackets: a JavaScript arrow's `x => ..`, which is not asked here.
  if (list.childCount === 0) return undefined;
  if (language === "rust") {
    /*
     * Counted by the commas, not by the nodes between them: a closure's `|_|`
     * writes its one parameter as a token the grammar does not name.
     */
    let written = false;
    const close = () => {
      if (written) { takes.names.push(""); takes.required += 1; }
      written = false;
    };
    for (const one of children(list)) {
      if (one.type === ",") { close(); continue; }
      if (/^[(|)]$/.test(one.type) || /comment/.test(one.type) || one.type === "attribute_item") continue;
      if (one.type === "self_parameter" || one.childForFieldName("pattern")?.type === "self") { takes.receiver = true; continue; }
      if (one.type === "variadic_parameter" || one.type === "...") { takes.rest = true; continue; }
      written = true;
    }
    close();
    return takes;
  }
  if (language !== "python") return undefined;
  let keywordOnly = false;
  for (const one of namedKids(list)) {
    if (/comment/.test(one.type)) continue;
    // `*` and `/` on their own: what follows is keyword-only, what came before positional-only.
    if (one.text === "*") { keywordOnly = true; continue; }
    if (one.text === "/") continue;
    // `a: int` holds the name, or the splat, as its first child; a default holds it on `name`.
    const typed = one.childForFieldName("type") !== null && one.childForFieldName("name") === null;
    const inner = typed ? firstNamed(one) : one;
    const star = inner?.child(0)?.type;
    if (star === "*") { takes.rest = true; keywordOnly = true; continue; }
    if (star === "**") { takes.anyKeyword = true; continue; }
    const name = one.childForFieldName("name") ?? (inner && inner.childCount === 0 ? inner : null);
    if (!name || name.childCount !== 0) return undefined;
    const optional = one.childForFieldName("value") !== null;
    if (keywordOnly) {
      takes.keywordOnly.push(name.text);
      if (!optional) takes.keywordRequired.push(name.text);
      continue;
    }
    // A parameter without a default after one with: not Python, so not read.
    if (!optional && takes.required !== takes.names.length) return undefined;
    takes.names.push(name.text);
    if (!optional) takes.required += 1;
  }
  return takes;
}

/** Whether Python accepts these arguments for these positional parameters, by its own binding rules. */
function bindsInPython(passes: CallPasses, names: readonly string[], required: number, takes: Takes): boolean {
  if (!takes.rest && passes.count > names.length) return false;
  for (const missing of names.slice(passes.count, required)) if (!passes.keywords.includes(missing)) return false;
  for (const needed of takes.keywordRequired) if (!passes.keywords.includes(needed)) return false;
  if (takes.anyKeyword) return true;
  const byKeyword = new Set([...names.slice(passes.count), ...takes.keywordOnly]);
  return passes.keywords.every((given) => byKeyword.has(given));
}

/**
 * Whether a routine that takes `takes` can be what this call runs.
 *
 * Python: every parameter filled by the call -- or, for a method, all but
 * the first, which the instance fills. A function is a method when it is
 * found on a class: written in one, or put on one (`Cls.run = helper`, `run
 * = helper` in a class body, `setattr`), which is what `bound` says of a
 * function written at the top of its file.
 *
 * Rust: exactly the parameters written, and for a method one more when the
 * call is not written `value.method(..)` -- `Type::method(value, ..)`, or the
 * method handed on as a value.
 */
function canTake(passes: CallPasses, takes: Takes, language: Language, bound: boolean): boolean {
  if (language === "rust") {
    if (takes.rest) return true;
    return passes.count === takes.names.length || (takes.receiver && passes.count === takes.names.length + 1);
  }
  if (bindsInPython(passes, takes.names, takes.required, takes)) return true;
  return (takes.receiver || bound) && takes.names.length > 0
    && bindsInPython(passes, takes.names.slice(1), Math.max(0, takes.required - 1), takes);
}

/** What Python programmers call the parameter an instance, or its class, fills. */
const RECEIVER_NAME = /^(self|cls|mcs|mcls|this)$/;

/** Python decorators that only change how a routine is bound, or mark it: it keeps its own parameters. */
const KEEPS_ITS_PARAMETERS = /^@\s*(staticmethod|classmethod|(abc\.)?abstractmethod|(typing\.|typing_extensions\.)?(override|final|overload))\s*$/;

/**
 * What every declaration of `name` in a file takes, or `undefined` when the
 * text does not say: something else is declared under the name (a class, a
 * value, an alias of another routine), a decorator or a Rust attribute macro
 * may have put a routine of another shape in its place, or a parameter list
 * this cannot read.
 */
function signaturesOf(side: { source: string; language: Language }, name: string): Takes[] | undefined {
  const tree = parseSource(side.source, side.language);
  if (!tree) return undefined;
  // Asked once per call nobody could place, of the same few names: read once per tree.
  const known = signatures_.get(tree) ?? new Map<string, Takes[] | null>();
  signatures_.set(tree, known);
  if (!known.has(name)) known.set(name, readSignatures(tree, side, name) ?? null);
  return known.get(name) ?? undefined;
}

const signatures_ = new WeakMap<Tree, Map<string, Takes[] | null>>();

function readSignatures(tree: Tree, side: { source: string; language: Language }, name: string): Takes[] | undefined {
  const found: Takes[] = [];
  const holders = side.language === "python" ? holdersIn(tree.rootNode) : undefined;
  // The declaration index's own list (`body.ts`): a path that ends in the name (`Other::two(..)`) declares nothing.
  for (const { node, soup } of declaredShapes(side.source, side.language)?.get(name) ?? []) {
    // Out of a macro's tokens: nothing says what it takes.
    if (soup) return undefined;
    const value = node.childForFieldName("value") ?? node.childForFieldName("right");
    const routine = parametersOf(node) ? node : value && writtenOnTheSpot(value) ? value : undefined;
    if (!routine) return undefined;
    if (side.language === "python") {
      const holder = enclosing(side.source, side.language, node)[0];
      if (holder?.type === "decorated_definition"
        && namedKids(holder).some((one) => one.type === "decorator" && !KEEPS_ITS_PARAMETERS.test(one.text.trim()))) return undefined;
    } else if (side.language === "rust" && !inertAttributes(node)) return undefined;
    const takes = takesOf(parametersOf(routine), side.language);
    if (!takes) return undefined;
    if (holders && (holders.has(node.id) || RECEIVER_NAME.test(takes.names[0] ?? ""))) takes.receiver = true;
    found.push(takes);
  }
  return found.length === 0 ? undefined : found;
}

/** Where the head is written so that it can run under another name, for every name it has -- or `undefined` with no index to ask. */
function storedFor(from: CallSide, to: CallSide & { names: string[] }): StoredFinding[] | undefined {
  if (!from.storedFindings) return undefined;
  return to.names.flatMap((name) => [
    ...from.storedFindings!(name.replace(/^(#|r#)/, ""), onlyAMethod(to.source, to.language, name), to.language),
  ]);
}

/**
 * Whether the call passes arguments no declaration of the head can take
 * (Python, Rust), and none of the functions with no name that call the head
 * can either.
 *
 * The language refuses such a call whatever value is called and however the
 * head got there. `handler(req)` cannot be running `connect(self, req,
 * traces, timeout)`; if `handler` is `partial(connect, traces=..)` built
 * somewhere else, the tail calls the adapter it was given, and the adapter
 * calls `connect` -- a step, as any call through a named helper is (owner
 * decision, 2026-11-25).
 *
 * A function with no name is different: `{ on_error: lambda e: handle(e) }`
 * is `handle` under another name as far as this reading goes (#351), so each
 * one around a call of the head is put to the same test, and one that fits
 * keeps the arrow a doubt.
 *
 * Never for a routine the language calls with arguments of its own -- a
 * Python `__dunder__` other than `__call__` -- nor a decorated one, whose
 * decorator may answer with any shape.
 */
function misfits(passes: CallPasses | undefined, from: CallSide, to: CallSide & { names: string[] }): boolean {
  if (!passes || passes.open || passes.made || to.names.length === 0) return false;
  if ((to.language !== "python" && to.language !== "rust") || from.language !== to.language) return false;
  const stored = storedFor(from, to);
  if (!stored || stored.some((one) => one.how === "unread" || one.how === "decorated")) return false;
  const bound = stored.some((one) => one.attached === true);
  for (const name of to.names) {
    if (to.language === "python" && DUNDER.test(name) && name !== "__call__") return false;
    const signatures = signaturesOf(to, name);
    if (!signatures || signatures.some((takes) => canTake(passes, takes, to.language, bound))) return false;
  }
  for (const one of stored) {
    if (one.how !== "wrapped") continue;
    if (!one.wrappers || one.wrappers.length === 0) return false;
    const written = one.file === from.file ? from : one.file === to.file ? to : from.open?.(one.file);
    const tree = written && written.language === to.language ? parseSource(written.source, written.language) : undefined;
    if (!tree) return false;
    for (const at of one.wrappers) {
      const wrapper = nodeSpanning(tree, at, writtenOnTheSpot);
      // A function with no name may sit on a class too (`run = lambda self, x: ..`): either reading counts.
      const takes = wrapper ? takesOf(parametersOf(wrapper), to.language) : undefined;
      if (!takes || canTake(passes, takes, to.language, true)) return false;
    }
  }
  return true;
}

const spans_ = new WeakMap<Tree, Map<string, Node[]>>();

/** The node written at exactly this range that passes `test`: found by position, since a site keeps ranges and not nodes. */
function nodeSpanning(tree: Tree, at: { start: number; end: number }, test: (node: Node) => boolean): Node | undefined {
  let index = spans_.get(tree);
  if (!index) {
    index = new Map<string, Node[]>();
    const all = index;
    each(tree.rootNode, (node) => {
      if (node.childCount === 0) return;
      const key = `${node.startIndex}:${node.endIndex}`;
      const list = all.get(key);
      if (list) list.push(node); else all.set(key, [node]);
    });
    spans_.set(tree, index);
  }
  return index.get(`${at.start}:${at.end}`)?.find(test);
}

/** Routines a language runs when a value of their class is made, by name. */
const RUN_WHEN_MADE = /^(constructor|new|__\w+__|drop|default)$/;

/** Python decorators that leave a method a plain method of its class. */
const STILL_A_METHOD = /^@\s*(staticmethod|classmethod|property|\w+\.(setter|getter|deleter)|(functools\.)?cached_property|(abc\.)?abstractmethod|(typing\.|typing_extensions\.)?(overload|override|final))\s*$/;

/**
 * Whether a call that came to rest on a class of the head's file made one
 * and so cannot be the head: every head is a plain routine, which making a
 * class does not run.
 *
 * `new Session()` and Python's `Session()` run the constructor, and whatever
 * else of Session runs then is called by the constructor: a step, which the
 * route check shows (`connect -> Connection -> .. -> expired`). Before, a
 * method of the class kept the arrow quiet because its name is written
 * inside the class it is declared in (`runWhenMade`).
 *
 * Kept a doubt: a constructor or a dunder, which making one does run; a
 * decorated routine (a validator, a hook, a framework's handler), which the
 * decorator may run then; a name the class's own code writes outside its
 * routines -- a field's initializer, `field(default_factory=make)`, a class
 * attribute -- because that code runs when one is made and is in no routine
 * a route could show; the head under another name. Not Rust: `Type::new()`
 * is a function like any other.
 */
function madeNotCalled(to: CallSide & { names: string[] }, landed: string): boolean {
  if (to.language === "rust") return false;
  if (!isTypeName(to.source, landed, to.language) || isRoutine(to.source, landed, to.language)) return false;
  const tree = parseSource(to.source, to.language);
  const type = typeDeclarationsOf(to.source, to.language, landed);
  if (!tree || type.length === 0) return false;
  for (const head of to.names) {
    if (RUN_WHEN_MADE.test(head) || RUN_BY_JAVASCRIPT.has(head) || head.startsWith("[") || aliases(to.source, head, landed)) return false;
    let routines = 0;
    let other = false;
    for (const { node, soup } of declaredShapes(to.source, to.language)?.get(head) ?? []) {
      const value = node.childForFieldName("value") ?? node.childForFieldName("right");
      if (soup || (!parametersOf(node) && !(value && writtenOnTheSpot(value)))) { other = true; break; }
      routines += 1;
      // A decorator -- on the routine, or just before it in the class body -- may be what making one runs.
      const holder = enclosing(to.source, to.language, node)[0];
      const decorators = [
        ...namedKids(node).filter((one) => one.type === "decorator"),
        ...(holder?.type === "decorated_definition" ? namedKids(holder).filter((one) => one.type === "decorator") : []),
        ...decoratorsBefore(holder, node),
      ];
      if (decorators.some((one) => !(to.language === "python" && STILL_A_METHOD.test(one.text.trim())))) other = true;
    }
    if (other || routines === 0) return false;
    // The class's own code outside its routines names the head: it runs when one is made.
    const word = wholeName(head);
    for (const declaration of type) {
      let text = declaration.text;
      const inside: Array<[number, number]> = [];
      each(declaration, (node) => {
        if (node.id === declaration.id) return;
        const value = node.childForFieldName("value") ?? node.childForFieldName("right");
        const body = parametersOf(node) ? node : value && parametersOf(value) ? value : undefined;
        if (body && body.childForFieldName("body") && declarationName(node)) inside.push([node.startIndex, node.endIndex]);
      });
      for (const [start, end] of inside) {
        const first = start - declaration.startIndex;
        text = text.slice(0, first) + " ".repeat(end - start) + text.slice(first + (end - start));
      }
      if (word.test(text)) return false;
    }
  }
  return true;
}

/** Every declaration of a class named `name` in a file. */
function typeDeclarationsOf(source: string, language: Language, name: string): Node[] {
  const tree = parseSource(source, language);
  const found: Node[] = [];
  if (!tree) return found;
  each(tree.rootNode, (node) => {
    if (declarationName(node)?.text === name && node.childForFieldName("body") && !parametersOf(node)) found.push(node);
  });
  return found;
}

/** TypeScript's decorators written just before a member in its class body, which the grammar lists beside it. */
function decoratorsBefore(holder: Node | undefined, member: Node): Node[] {
  if (!holder) return [];
  const siblings = namedKids(holder);
  const out: Node[] = [];
  for (let at = siblings.findIndex((one) => one.id === member.id) - 1; at >= 0; at -= 1) {
    const before = siblings[at]!;
    if (before.type === "decorator") out.push(before);
    else if (!/comment/.test(before.type)) break;
  }
  return out;
}

/** Macros that build a name out of pieces: what their expansion calls is not written anywhere. */
const PASTES_NAMES = /\b(paste|concat_idents|seq|duplicate|duplicate_item|interpolate_idents)\s*!/;

/** A name written the way a constant is: a `const` or `static` may hold a function under any name. */
const CONSTANT_NAME = /^[A-Z0-9_]+$/;

/**
 * Whether a macro call nobody could read to the end -- a `macro_rules!` of
 * the repository whose expansion makes calls of its own -- cannot run the
 * head (Rust).
 *
 * `macro_rules!` has no way to build a name, and Rust none to look a
 * function up by one while the program runs. So an expansion calls what its
 * template writes and what its arguments write, and nothing else. The
 * arguments were read as code already (`readMacro`), each call in them a
 * site of its own; what is left is the template, all the way down through
 * the macros it calls. clap's `debug!("..")` builds a string and prints it,
 * and before, one of those kept every arrow out of a parser routine quiet.
 *
 * Not the head when no template writes the head's name, and every call a
 * template makes is one whose name says what it runs:
 *
 *   `.name(..)`            a method named so
 *   `a::b::name(..)`       a function named so, unless the name is spelt
 *                          like a constant, which may hold any function
 *   `name(..)`             a function this file or the macro's declares, a
 *                          type's constructor, or std's (`Ok`, `Some`)
 *   `name!(..)`            another `macro_rules!` of the repository, read
 *                          the same way, or std's
 *
 * Refused: a callee that is an argument (`$f(..)`), since the argument may
 * be a value holding any function; a callee in brackets (`($x.f)(..)`); a
 * bare name nothing declares -- a function or a macro -- which may be a local
 * the template bound to an argument, or a library's; a macro of this crate
 * written by its path, which is not followed; anything that pastes names
 * together; a head the repository renames on import (`use a::head as
 * other`), which a template may call as `other`.
 */
function macroNeverRuns(site: CallSitePlaced, from: CallSide, to: CallSide & { names: string[] }): boolean {
  if (from.language !== "rust" || to.language !== "rust" || !site.macro?.read || to.names.length === 0) return false;
  if (!to.names.every((name) => isRoutine(to.source, name, to.language))) return false;
  const stored = storedFor(from, to);
  if (!stored || stored.some((one) => one.how === "unread" || one.how === "renamed")) return false;
  const tree = parseSource(from.source, "rust");
  const bindings = bindingsIn(from.source, "rust");
  if (!tree || !bindings) return false;
  const invocation = nodeSpanning(tree, site.macro.at, (node) => node.type === "macro_invocation");
  if (!invocation) return false;
  const heads = to.names.map((name) => wholeName(name.replace(/^r#/, "")));
  if (heads.some((word) => word.test(invocation.text)) || PASTES_NAMES.test(invocation.text)) return false;
  const origin = macroOrigin(invocation, from, bindings);
  if (origin.kind !== "repo") return false;
  return templatesNeverRun(origin.definitions, from, heads, 0, new Set());
}

function templatesNeverRun(definitions: MacroDefinition[], side: CallSide, heads: RegExp[], depth: number, seen: Set<string>): boolean {
  if (depth > 6) return false;
  for (const definition of definitions) {
    const key = `${definition.file}:${definition.node.startIndex}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const text = definition.node.text;
    if (heads.some((word) => word.test(text)) || PASTES_NAMES.test(text)) return false;
    for (const rule of children(definition.node)) {
      if (rule.type !== "macro_rule") continue;
      const right = rule.childForFieldName("right");
      if (right && !templateNeverRuns(right, definition, side, heads, depth, seen)) return false;
    }
  }
  return true;
}

function templateNeverRuns(tokens: Node, definition: MacroDefinition, side: CallSide, heads: RegExp[], depth: number, seen: Set<string>): boolean {
  for (let at = 0; at < tokens.childCount; at += 1) {
    const token = tokens.child(at)!;
    if (token.type === "token_tree" || token.type === "token_repetition") {
      // `#[cfg(feature = "x")]` written in the template is an attribute, not a call.
      const attribute = tokens.child(at - 1)?.type === "#" || (tokens.child(at - 1)?.type === "!" && tokens.child(at - 2)?.type === "#");
      if (attribute) continue;
      // `(..)(..)`, `xs[i](..)`, `$($arg)*(..)`: a call of whatever the brackets, or the arguments, hold.
      const before = tokens.child(at - 1)?.type;
      if (token.type === "token_tree" && token.text.startsWith("(") && (before === "token_tree" || before === "token_repetition")) return false;
      if (!templateNeverRuns(token, definition, side, heads, depth, seen)) return false;
      continue;
    }
    if (token.type !== "identifier" && token.type !== "metavariable") continue;
    const next = tokens.child(at + 1);
    const call = next?.type === "token_tree" && next.text.startsWith("(");
    const macro = next?.type === "!" && tokens.child(at + 2)?.type === "token_tree";
    if (!call && !macro) continue;
    // The path written before the name: `a::b::name(..)`, `$crate::x(..)`.
    const steps = [token.text];
    let before = at - 1;
    while (before >= 1 && tokens.child(before)?.type === "::" && /^(identifier|metavariable|crate|self|super)$/.test(tokens.child(before - 1)?.type ?? "")) {
      steps.unshift(tokens.child(before - 1)!.text);
      before -= 2;
    }
    const leading = before >= 0 && tokens.child(before)?.type === "::";
    const method = !leading && before >= 0 && tokens.child(before)?.type === ".";
    // The callee is an argument: whatever the caller wrote there, a value holding any function included.
    if (token.type === "metavariable") return false;
    if (macro) {
      if (steps.length > 1 || leading) {
        // A path into this crate is not followed; a library's macro reaches its own crate and what it is handed (#471).
        if (/^(\$?crate|self|super)$/.test(steps[0]!)) return false;
        continue;
      }
      const source = sourceOf(definition, side) ?? "";
      const inner = macroRulesIn(definition.file, source, token.text);
      const found = inner.length > 0 ? inner : crateMacros(token.text, definition.file, side.open);
      if (found) {
        if (!templatesNeverRun(found, side, heads, depth + 1, seen)) return false;
        continue;
      }
      if (providedByLanguage(token.text, "rust") && !UNREAD_STD_MACROS.has(token.text)) continue;
      return false;
    }
    if (method) continue;
    if (steps.length > 1 || leading) {
      if (CONSTANT_NAME.test(token.text)) return false;
      continue;
    }
    if (STD_CALLS.has(token.text) || /^[A-Z]\w*[a-z]/.test(token.text)) continue;
    const declares = new RegExp(`\\bfn\\s+${escapeName(token.text)}${NAME_END}`, "u");
    if (declares.test(sourceOf(definition, side) ?? "") || declares.test(side.source)) continue;
    return false;
  }
  return true;
}

/**
 * Whether a call nobody could place cannot be the head, on the TypeScript
 * compiler's word (calls research 2026-11, step 2): `handler(req)`,
 * `this.processFn(job)`, `strategy.apply(n)` run whatever value they are
 * given, and a function whose type does not fit that value's type cannot be
 * it -- unless something on the way forgot the type.
 *
 * So the compiler's "does not fit" (`calleeCanHold`) stands only when every
 * place the repository writes the head so that it can run without its name
 * (`stored.ts`) leaves it standing:
 *
 *   called from a function with no name  that function may be what the value
 *   (`(e) => handleFailed(e)`)           holds, so it must not fit either
 *   written as a value                   not handed to `any`, `unknown`,
 *                                        `Function`, `{}` or a type variable,
 *                                        and not cast (`forgetsShape`)
 *   read by a name in a string, renamed  the type question cannot follow it,
 *   on the way, decorated, unread        and the call stays a doubt
 *   written as a value in the tail's own  the tail may build what it calls out
 *   body                                 of the head -- `f.bind(this, a)`,
 *                                        `memo(f)` -- and a value of another
 *                                        type may still run it
 *
 * A plain call never runs a class's `constructor` -- JavaScript throws -- so
 * for that head the places do not matter.
 *
 * TypeScript at both ends only, and only where a compiler is on hand: a
 * JavaScript value's type is a guess, and without a compiler nobody asks.
 */
function typeCannotHold(
  calleeAt: { start: number; end: number } | undefined,
  from: CallSide & { routine: string },
  to: CallSide & { names: readonly string[] },
): boolean {
  if (!calleeAt || !from.calleeCanHold || !from.storedFindings || to.names.length === 0) return false;
  if (!TYPED.has(from.language) || !TYPED.has(to.language)) return false;
  const names = to.names.map((name) => name.replace(/^#/, ""));
  if (from.calleeCanHold(calleeAt, { file: to.file, names }) !== false) return false;
  if (names.every((name) => name === "constructor")) return true;
  let own: Array<[number, number]> | undefined;
  const inTail = (line: number) => (own ??= tailLines(from)).some(([first, last]) => first <= line && line <= last);
  for (const name of names) {
    for (const one of from.storedFindings(name, onlyAMethod(to.source, to.language, name), to.language)) {
      if (one.how === "value" && one.file === from.file && inTail(one.line)) return false;
      if (one.how === "wrapped") {
        if (!one.wrappers || one.wrappers.length === 0) return false;
        if (one.wrappers.some((at) => from.calleeCanHold!(calleeAt, { file: one.file, names: [], at }) !== false)) return false;
        continue;
      }
      if (one.how === "value" && from.forgetsShape?.(one.file, one.line, names) === false) continue;
      return false;
    }
  }
  return true;
}

/** The languages the type question is asked in. */
const TYPED = new Set<Language>(["ts", "tsx"]);

/** The 1-based lines the tail's own code spans: its routines, or a class tail's declaration. */
function tailLines(from: CallSide & { routine: string }): Array<[number, number]> {
  const typeTail = typeTailOf(from.source, from.language, from.routine);
  const nodes = typeTail ? typeTail.nodes : routinesNamed(from.source, from.routine, from.language).routines;
  return nodes.map((node) => [lineOf(from.source, node.startIndex), lineOf(from.source, node.endIndex)]);
}

/** Why a call cannot be the head: the test that said so. The name test is `runsItsOwnName`'s, asked just before this. */
type RuledOut = "shape" | "made" | "macro" | "type";

/**
 * The one place a call nobody could place is asked whether it can run the
 * head at all, whichever reading met it. `undefined` is "it could".
 *
 *   unplaced, in a macro                       the macro's template
 *   unplaced: a method on an untyped value,    what it passes
 *     a function value, a computed callee
 *   placed through an interface or an override what it passes
 *   placed on a class of the head's file       making one is not calling a method of it
 *   placed on a value of the head's file       a function value like any other: what it passes
 *
 * Each caller asks the name first (`runsItsOwnName`), which has its own
 * count in the red's sentence. A compiler's answer about the value called
 * belongs here too, as one more test beside `misfits`.
 */
function ruledOut(site: CallSitePlaced, from: CallSide & { routine: string }, to: CallSide & { names: string[] }): RuledOut | undefined {
  if (site.file === undefined) {
    if (site.why === "macro") return macroNeverRuns(site, from, to) ? "macro" : undefined;
    // Handed a function of this repository's: what it runs may be that function (`handsOn`).
    if (site.handsOn) return undefined;
    if (site.why !== "receiver" && site.why !== "computed" && site.why !== "local-callee") return undefined;
    return misfits(site.passes, from, to) ? "shape" : typeCannotHold(site.calleeAt, from, to) ? "type" : undefined;
  }
  if (site.concrete === false || site.overridden) {
    return misfits(site.passes, from, to) ? "shape" : typeCannotHold(site.calleeAt, from, to) ? "type" : undefined;
  }
  if (site.file !== to.file || site.declaredAs === undefined || to.names.includes(site.declaredAs)) return undefined;
  // Made and handed straight on -- `serve(new Handler())`, `<Widget />` -- is run by whoever was handed it.
  if (site.passes && !site.passes.handed && madeNotCalled(to, site.declaredAs)) return "made";
  // A field or a variable of the head's file: `self.callback(job)` runs whatever function was put there.
  if (!isRoutine(to.source, site.declaredAs, to.language) && !isTypeName(to.source, site.declaredAs, to.language)
    && misfits(site.passes, from, to)) return "shape";
  return undefined;
}

/* --------------------------------------------- a value is called by its name */

/** The words a declaration of a value opens with, in the three grammars; any other word declares something else. */
const VALUE_KEYWORDS = new Set([
  "const", "let", "var", "static", "readonly", "declare", "public", "private", "protected", "abstract", "override",
  "accessor", "mut", "pub", "ref", "for", "as", "with", "catch", "except",
]);

/** Names every language here writes for a value that is not a name: `true`, `None`, `undefined`. */
const LITERAL_NAMES = /^(true|false|null|undefined|NaN|Infinity|None|True|False)$/;

/** Whether a value is written out in full and holds nothing that runs: no call, no function, no name. */
function plainData(value: Node): boolean {
  let plain = true;
  const keys = new Set<number>();
  each(value, (node) => {
    if (!plain) return;
    const key = node.childForFieldName("key");
    if (key && node.childForFieldName("value")) keys.add(key.id);
    if (node.childForFieldName("function") || node.childForFieldName("arguments") || node.childForFieldName("constructor")
      || node.childForFieldName("macro") || node.childForFieldName("body") || parametersOf(node)) { plain = false; return; }
    if (node.childCount === 0 && node.isNamed && NAME_LEAF.test(node.type) && !keys.has(node.id) && !LITERAL_NAMES.test(node.text)) plain = false;
  });
  return plain;
}

/** The last name a node writes: `name` in `self.x.name`, in `"name"`, in `name`. */
function lastNameOf(node: Node): string | undefined {
  if (node.childCount === 0) return node.isNamed ? node.text : undefined;
  if (/^string/.test(node.type)) return node.text.replace(/^[a-zA-Z]*['"`]+|['"`]+$/g, "");
  for (let index = node.childCount - 1; index >= 0; index -= 1) {
    const child = node.child(index);
    if (child?.isNamed && !/comment/.test(child.type)) return lastNameOf(child);
  }
  return undefined;
}

/**
 * Whether everything the head's file writes under `name` is a value -- a
 * field, a variable, a constant, an object's key, a local, an attribute set
 * in a method -- and nothing that runs: no routine, no class, no type, no
 * alias, no function or class written out and given the name anywhere
 * (`x.name = function () {}`, `{ name: () => .. }`).
 *
 * `plain`: each time it is written with what it holds, that is data written
 * out in full (`limit = 3`, `unit: "ms"`), which no reading of it could call.
 *
 * A name nothing declares has to be written in the file and not brought in
 * from another, where it could be a routine. Not Rust for those: a name a
 * Rust file writes and does not declare may be a function a macro wrote.
 */
function valueOnly(to: { source: string; language: Language }, name: string): { plain: boolean; keyed: boolean; standsFor: string[] } | undefined {
  if (/^(constructor|__\w+__)$/.test(name)) return undefined;
  const tree = parseSource(to.source, to.language);
  if (!tree) return undefined;
  const bare = name.replace(/^(#|r#)/, "");
  let declared = 0;
  let held = 0;
  let other = false;
  let plain = true;
  let keyed = false;
  let counted = false;
  const standsFor = new Set<string>();
  each(tree.rootNode, (node) => {
    if (other) return;
    // `export { get as fetch }`: the name is another's, given on the way out.
    if (node.childForFieldName("alias")?.text === bare) { other = true; return; }
    /*
     * A member of a TypeScript `enum` is a number or a string and nothing
     * else, whether or not one is written beside it (`enum Kind { A, B = 2 }`).
     */
    const body = node.childForFieldName("body");
    const holder = body ? node.childForFieldName("name") : null;
    if (body && holder && to.language !== "rust" && keywordOf(node, holder) === "enum") {
      for (const member of namedKids(body)) {
        if ((member.childForFieldName("name") ?? member).text === bare) counted = true;
      }
    }
    const value = node.childForFieldName("value") ?? node.childForFieldName("right");
    const target = node.childForFieldName("left") ?? node.childForFieldName("key") ?? node.childForFieldName("name");
    if (value && target && lastNameOf(target)?.replace(/^(#|r#)/, "") === bare) {
      // A function or a class written out and put under the name is a routine, wherever that is.
      if (parametersOf(value) || value.childForFieldName("body")) { other = true; return; }
      held += 1;
      if (!plainData(value)) plain = false;
      // Kept under a key: `{ "unit": f }`, `table["unit"] = f`, `dict(unit=f)`.
      if (node.childForFieldName("key") || /^string/.test(lastLeafType(target)) || node.childForFieldName("left") === null && node.childForFieldName("name") !== null && /argument/.test(node.type)) keyed = true;
      /*
       * `fetch = get`, `{ error: log }`, `self.send = send or default_send`:
       * the value is another name's, and a body that writes that name may be
       * calling this very thing (`aliases`, #430). Only a name standing on
       * its own: what a call hands back is its own, and `action.error` reads
       * a member of something else.
       */
      const names = (inner: Node): void => {
        if (inner.childForFieldName("arguments") || inner.childForFieldName("constructor") || MEMBER_READ.has(inner.type)
          || inner.type === "scoped_identifier") return;
        if (inner.childCount === 0) {
          if (inner.isNamed && NAME_LEAF.test(inner.type)) standsFor.add(inner.text.replace(/^(#|r#)/, ""));
          return;
        }
        for (const child of children(inner)) names(child);
      };
      names(value);
    }
  });
  if (other) return undefined;
  // What the file declares under the name, by the declaration index's own list (`body.ts`).
  for (const { node, nameNode, soup } of declaredShapes(to.source, to.language)?.get(name) ?? []) {
    declared += 1;
    // Out of a macro's tokens, a routine, a macro: not a value, or nothing says.
    if (soup || parametersOf(node) || /variant|macro/.test(node.type)) return undefined;
    const value = node.childForFieldName("value") ?? node.childForFieldName("right");
    // A container: a class, a struct, an enum, a trait, an interface, a module. Not a `catch (e) {..}` or a loop, whose body is what runs with the binding.
    if (node.childForFieldName("name")?.id === nameNode.id && node.childForFieldName("body") && !value && !node.childForFieldName("type")) return undefined;
    const keyword = keywordOf(node, nameNode);
    if (keyword !== undefined && !VALUE_KEYWORDS.has(keyword)) return undefined;
    if (to.language === "python" && /\bTypeAlias\b/.test(node.childForFieldName("type")?.text ?? "")) return undefined;
    if (!value) plain = false;
  }
  // A name brought in from another file is whatever it is there.
  const bindings = bindingsIn(to.source, to.language);
  if (!bindings || bindings.imported.has(bare) || bindings.shadowed.has(bare) || bindings.forwarded.has(bare)) return undefined;
  if (isRoutine(to.source, name, to.language) || isTypeName(to.source, name, to.language) || typeTailOf(to.source, to.language, name)) return undefined;
  if (declared === 0) {
    if (to.language === "rust" || bindings.wildcard || !wholeName(bare).test(codeOnly(to.source, to.language))) return undefined;
  }
  return {
    plain: counted || (plain && held > 0), keyed,
    standsFor: [...standsFor].filter((one) => !LITERAL_NAMES.test(one) && !OWN.has(one)),
  };
}

/** The type of the last leaf a node writes: a string's, for `table["unit"]`. */
function lastLeafType(node: Node): string {
  let at = node;
  for (;;) {
    if (/^string/.test(at.type)) return at.type;
    let next: Node | undefined;
    for (let index = at.childCount - 1; index >= 0 && !next; index -= 1) {
      const child = at.child(index);
      if (child?.isNamed && !/comment/.test(child.type)) next = child;
    }
    if (!next) return at.type;
    at = next;
  }
}

/**
 * Ways a body reads a member, or a name, it does not write: any of them may
 * be the value. A JavaScript property is read by a computed key
 * (`readsByAComputedKey`) or through `Object.values` and its kin; a Python
 * attribute or variable through `getattr`, `vars`, `__dict__`, `globals`.
 */
const READS_ANY_NAME: Partial<Record<Language, RegExp>> = (() => {
  const javascript = /\beval\b|\bFunction\s*\(|\bReflect\b|\bObject\s*\.\s*(values|entries|getOwnPropertyDescriptors?)\b/;
  return {
    python: /\b(getattr|eval|exec|vars|globals|locals|dir|__dict__|__getattribute__|methodcaller|attrgetter|inspect)\b/,
    ts: javascript, tsx: javascript, js: javascript,
  };
})();

/** And the ways Python reads what a dictionary keeps under a key, for a value that is kept under one. */
const READS_ANY_KEY = /\.\s*(values|items|get|pop|setdefault)\s*\(/;

/** Whether a body reads a member by a key that is not written out: `table[kind]`, `handlers[i]`. A type's `T[K]` is not one. */
function readsByAComputedKey(body: Node): boolean {
  let computed = false;
  const visit = (node: Node, inType: boolean): void => {
    if (computed) return;
    const index = inType ? null : node.childForFieldName("index") ?? node.childForFieldName("subscript");
    if (index && !plainData(index)) { computed = true; return; }
    for (let at = 0; at < node.childCount; at += 1) {
      const child = node.child(at);
      if (!child) continue;
      const field = node.fieldNameForChild(at);
      visit(child, inType || field === "type" || field === "return_type" || field === "type_arguments" || /^type(_|$)|_type$/.test(child.type));
    }
  };
  visit(body, false);
  return computed;
}

/** Arguments and members that stand for everything a container holds: `f(*xs)`, `f(**opts)`, `{ ...obj }`, Rust's `S { ..base }`. */
const HANDS_ALL_ON = /^(list_splat|dictionary_splat|spread_element|base_field_initializer)$/;

/**
 * Whether the tail can call a value without writing its name, because it
 * calls something it took out of a container, or hands a whole container on:
 *
 *   `for h in self.handlers: h()`          a loop's variable is called
 *   `hooks.forEach((f) => f())`,           a parameter of a function written
 *   `hs.iter().for_each(|h| h(1))`         inside the tail is called
 *   `h = self.pending.pop()` .. `h()`      a local the body set is called
 *   `self._callbacks[k](x)`, `pick()(x)`   the callee has no name at all
 *   `xs[0].call(this)`, `f.call_once(..)`  a value run through `call`/`apply`
 *   `run(**opts)`, `{ ...this }`,          everything a container holds is
 *   `Job { ..*job }`                       handed on at once
 *
 * A container may hold the value -- `handlers = [self.on_error]` -- and each
 * of these runs, or passes on, whatever it holds. The one call of a value
 * this lets through is the tail calling its own parameter: that is "calls a
 * function it was handed", and the arrow belongs at whoever handed it.
 *
 * Read off the tail's own call sites: `local-callee` is a name the routine
 * binds, `computed` a callee with no name.
 */
function callsWhatItTookOut(from: CallSide & { routine: string }): boolean {
  const reading = ownBodies(from);
  if (!reading.read) return true;
  const own = new Set<string>();
  const routines = typeTailOf(from.source, from.language, from.routine)?.routines
    ?? routinesNamed(from.source, from.routine, from.language).routines;
  for (const routine of routines) {
    const list = parametersOf(routine) ?? parametersOf(routine.childForFieldName("value"));
    if (list) each(list, (leaf) => { if (leaf.childCount === 0 && NAME_LEAF.test(leaf.type)) own.add(leaf.text); });
  }
  for (const body of reading.bodies) {
    for (const site of body.sites) {
      if (site.file !== undefined) continue;
      if (site.why === "computed" || RUNS_WHAT_IT_HOLDS.has(site.name)) return true;
      if (site.why === "local-callee" && !own.has(site.name)) return true;
    }
  }
  let all = false;
  for (const node of ownNodes(from)) {
    each(node, (inner) => {
      if (all || inner.childCount === 0) return;
      if (HANDS_ALL_ON.test(inner.type)) all = true;
      // And by the token, where a grammar names the node otherwise: `...x`, `**x`. Not a parameter's own `...rest`.
      const first = inner.child(0)?.type;
      if ((first === "..." || first === "**") && !/pattern|parameter/.test(inner.type)) all = true;
    });
  }
  return all;
}

/**
 * Whether the head is a value and the tail's own code never writes its name
 * (owner decision, 2026-11-25: a value is called by its name).
 *
 * "`execute` calls `failureReason`", a field: to call what a field, a
 * variable or a key holds, code has to read it, and reading it writes its
 * name -- `this.failureReason()`, `const { failureReason } = state`,
 * `table["unit"]`. A routine that never does may still be handed, through a
 * parameter, the function that slot once held; then it calls its parameter,
 * and the arrow belongs at whoever read the slot. Before, such an arrow was
 * "not sure" whenever the routine made one call nobody could place.
 *
 * The name is the head's own, or the one an import of the tail's file gives
 * it (`import { table as t }`, a default import of the head's file), or one
 * the value is written as standing for (`fetch = get`: a tail that calls
 * `get` may be calling what `fetch` holds). Kept a doubt:
 *
 *   a read by a key that is not written out   `table[kind]`, `getattr(x, k)`,
 *                                             `Object.values(x)`, and for a
 *                                             value kept under a key `d.get(k)`,
 *                                             `d.items()`
 *   a call of something taken out of a        `for h in self.handlers: h()`,
 *   container, or a container handed on whole `cbs[k](x)`, `run(**opts)`
 *                                             (`callsWhatItTookOut`)
 *       -- neither of these two when the value is plainly data, which
 *          nothing can call
 *   the value renamed in some other file      `export { table as t }`, which
 *                                             the tail may import as `t`
 *   a class tail with code it did not write   a base elsewhere, a decorator
 *   a parse that recovered inside the tail
 *
 * Rust has no way to read a member by a computed name, so of these it needs
 * only the call of something taken out of a container.
 */
function valueNeverNamed(from: CallSide & { routine: string }, to: CallSide & { names: string[] }): boolean {
  if (to.names.length === 0) return false;
  let plain = true;
  let keyed = false;
  const known = new Set(to.names.map((name) => name.replace(/^(#|r#)/, "")));
  for (const name of to.names) {
    const value = valueOnly(to, name);
    if (!value) return false;
    plain &&= value.plain;
    keyed ||= value.keyed;
    // What the value stands for: a tail that writes that name may be calling the same thing.
    for (const other of value.standsFor) known.add(other);
  }
  const stored = storedFor(from, to);
  if (!stored || stored.some((one) => one.how === "unread" || (one.how === "renamed" && one.file !== from.file))) return false;
  for (const [local, binding] of bindingsIn(from.source, from.language)?.imported ?? []) {
    if (binding.name !== undefined ? known.has(binding.name) : !binding.namespace
      && from.imports.some((one) => one.specifier === binding.specifier && one.file === to.file)) known.add(local);
  }
  const typeTail = typeTailOf(from.source, from.language, from.routine);
  if (typeTail && (typeTail.notWhole ?? (from.language === "rust" ? crateNotWhole(from, typeTail) : undefined))) return false;
  const nodes = ownNodes(from);
  if (nodes.length === 0) return false;
  if (!plain && callsWhatItTookOut(from)) return false;
  const code = codeOnly(from.source, from.language);
  const readsAny = plain ? undefined : READS_ANY_NAME[from.language];
  for (const node of nodes) {
    if (incomplete(node)) return false;
    const text = code.slice(node.startIndex, node.endIndex);
    for (const name of known) if (wholeName(name).test(text)) return false;
    if (plain || from.language === "rust") continue;
    if (readsAny?.test(text) || readsByAComputedKey(node)) return false;
    if (keyed && from.language === "python" && READS_ANY_KEY.test(text)) return false;
  }
  return true;
}

/** `closedBodyRefutes` as it was before #357: the text reading alone. */
function textClosed(
  from: CallSide & { routine: string },
  to: CallSide & { names: string[] },
  madeOnly = false,
): { evidence: CallsRefutedEvidence; readMacros?: true } | { reached: CallsWrongRoutineEvidence; readMacros?: true } | { why: CallsNotClosed } {
  const typeTail = typeTailOf(from.source, from.language, from.routine);
  const reading = typeTail ? ownBodies(from) : callSitesIn(from);
  if (!reading.read) return { why: "unreadable" };
  const bodies = typeTail ? reading.bodies : reading.bodies.filter((body) => body.routine === from.routine);
  if (bodies.length === 0) return { why: "routine-not-found" };
  /*
   * A routine stops at its first wall. A class tail (#459) reads every wall
   * and shows one a compiler can take down ahead of one it cannot: a live
   * check starts a compiler only for the reason it is shown, and a class has
   * many more calls than a routine to hit an unanswerable one first (#405).
   */
  let wall: CallsNotClosed | undefined;
  const answerable = (one: CallsNotClosed | undefined) => one === "receiver" || one === "abstract-receiver";
  const stop = (one: CallsNotClosed): { why: CallsNotClosed } | undefined => {
    if (!typeTail) return { why: one };
    if (!wall || (!answerable(wall) && answerable(one))) wall = one;
    return undefined;
  };

  let sites = 0;
  let dispatched = 0;
  let untyped = 0;
  /** Calls of a value whose type cannot hold the head (`typeCannotHold`). */
  let cannotHold = 0;
  const untypedAt: Array<{ start: number; end: number }> = [];
  let misfit = 0;
  let inMacros = 0;
  let ruledOutAt: Array<{ start: number; end: number }> | undefined;
  /** A call ruled out by a test other than its name: counted, and kept for the compilers to be asked about. */
  const rule = (site: CallSitePlaced, by: RuledOut): void => {
    if (by === "shape") misfit += 1;
    if (by === "macro") inMacros += 1;
    if (by === "type") cannotHold += 1;
    ruledOutAt ??= [];
    if (site.nameAt) ruledOutAt.push(site.nameAt);
    sites += 1;
  };
  const reached: Array<{ name: string; line: number }> = [];
  let hooked: boolean | undefined;
  const elsewhere: Array<{ name: string; line: number }> = [];
  for (const body of bodies) {
    for (const site of body.sites) {
      // Open: something unplaced, and the site says what stopped it.
      if (site.file === undefined) {
        /*
         * A method called on a value nothing could type still runs a routine
         * of the name it calls, as a call through an interface does: read
         * by the same rule (`runsItsOwnName`).
         */
        if (site.why === "receiver" && !site.handsOn && runsItsOwnName(site, from, to)) {
          untyped += 1;
          if (site.nameAt) untypedAt.push(site.nameAt);
          sites += 1;
          continue;
        }
        // Or it is a call that cannot run the head at all, whatever it does run (`ruledOut`).
        const cannot = ruledOut(site, from, to);
        if (cannot) { rule(site, cannot); continue; }
        const stopped = stop(site.why ?? "unplaced");
        if (stopped) return stopped;
        continue;
      }
      if (site.byName && (hooked ??= runsOnRead(to, to.names))) {
        const stopped = stop("dynamic");
        if (stopped) return stopped;
        continue;
      }
      /*
       * `concrete` is only ever set by a checker's answer, and since #353 an
       * `own` call the class does not declare is put to one too -- a
       * `self.callback()` lands on an attribute, which runs whatever was put
       * there. So the guard is on the answer, not on how the call was spelt.
       */
      if (site.concrete === false || site.overridden) {
        /*
         * A call through an interface, a trait or an override runs a
         * routine of the name it calls (#351). Where the head has other
         * names and nothing stores it under one, that call is read.
         */
        if (runsItsOwnName(site, from, to)) {
          dispatched += 1;
          sites += 1;
          continue;
        }
        // Or it passes what the head cannot take, whatever implements it (`ruledOut`).
        const cannot = ruledOut(site, from, to);
        if (cannot) { rule(site, cannot); continue; }
        const stopped = stop(site.concrete === false ? "abstract-receiver" : "overridden");
        if (stopped) return stopped;
        continue;
      }
      if (site.file === to.file) {
        /*
         * The near miss (#329). Three ways this can go, and only one of them
         * is an accusation:
         *
         *   the resting name is one of the head's  the call is the arrow's
         *                                          own, however it was spelt
         *                                          at the call site -- present,
         *                                          and not this word's business
         *   the resting name was never read        the text does not say what
         *                                          this reaches, so neither
         *                                          does this reader
         *   a different routine, named             the thing worth saying
         */
        // Run on a value of the head that already exists: it creates none (#503).
        if (madeOnly && site.declaredAs !== undefined && plainRoutinesOnly(to, site.declaredAs)) {
          sites += 1;
          continue;
        }
        /*
         * Rust's `PatternType::DynamicSet(set, data)` builds a value of a
         * tuple variant, or of a tuple struct, and runs no function (#460):
         * declared beside the head -- actix's `resource.rs` -- it named no
         * routine, and the reading stopped there.
         */
        if (site.declaredAs === undefined && site.name && !to.names.includes(site.name)
          && buildsAValueOnly(to.source, to.language, site.name)) {
          elsewhere.push({ name: site.name, line: site.line });
          sites += 1;
          continue;
        }
        if (site.declaredAs === undefined || to.names.includes(site.declaredAs)) {
          const stopped = stop("reaches-the-file");
          if (stopped) return stopped;
          continue;
        }
        if (cannotBeTheHead(to, site.declaredAs)) {
          elsewhere.push({ name: site.declaredAs, line: site.line });
          sites += 1;
          continue;
        }
        /*
         * The head is a class, and a compiler landed this call on a routine another class of the
         * file holds -- one the head neither is nor derives from. It is that class's, whatever name the two share.
         */
        if (site.declaredIn !== undefined && to.names.every((name) => isTypeName(to.source, name, to.language))
          && to.names.every((name) => name !== site.declaredIn && lineageWhole(to, name) && !lineageOf(to, name).has(site.declaredIn!))) {
          elsewhere.push({ name: site.declaredAs, line: site.line });
          sites += 1;
          continue;
        }
        /*
         * It made one of a class there, which runs its constructor and not
         * the head; or it called a value kept there with arguments the head
         * does not take (`ruledOut`).
         */
        const cannot = ruledOut(site, from, to);
        if (cannot) {
          if (cannot === "made") elsewhere.push({ name: site.declaredAs, line: site.line });
          rule(site, cannot);
          continue;
        }
        /*
         * And the head's file has to actually declare a routine by that name
         * (#329's measurement). `measure:wrong-routine` put every placed name
         * to a real compiler over `.corpus`: the *name* was never wrong, and
         * the **file** was wrong 43 times in ~2,700 -- always the same two
         * shapes, an inherited method placed at the subclass's file
         * (`subscribe` at `focusManager.ts`, declared in `subscribable.ts`)
         * and a standard-library method placed at the file its receiver came
         * from (`find` at `mutation.ts`, declared in `lib.es2015.core.d.ts`).
         *
         * The arrow is still not calling the head in either case, so the
         * verdict would survive. The *sentence* would not: it would name a
         * routine to point the arrow at that is not in that file at all. An
         * accusation whose advice is fiction is not an accusation worth
         * making, so the reader keeps its silence unless it read the
         * declaration it is about to name.
         */
        if (!isRoutine(to.source, site.declaredAs, to.language)) {
          const stopped = stop("reaches-the-file");
          if (stopped) return stopped;
          continue;
        }
        reached.push({ name: site.declaredAs, line: site.line });
      }
      sites += 1;
    }
  }
  if (wall) return { why: wall };
  /*
   * Every call a class tail writes was placed. What it runs without writing
   * it -- a base, a decorator, an `impl` in another file -- is the last thing
   * between that and an accusation.
   */
  const notWhole = typeTail
    ? typeTail.notWhole ?? (from.language === "rust" ? crateNotWhole(from, typeTail) : undefined)
    : undefined;
  if (notWhole) return { why: notWhole };
  const line = typeTail ? typeTail.line : bodies[0]!.line;
  // A macro ruled out by its template is a macro read: where rustc built the tail, its list still judges (#471).
  const readMacros = inMacros > 0 || bodies.some((body) => body.readMacros) ? { readMacros: true as const } : {};
  if (reached.length === 0) {
    return { evidence: {
      routine: from.routine, line, sites,
      ...(elsewhere.length > 0 ? { elsewhere } : {}),
      ...(dispatched > 0 ? { dispatched } : {}),
      ...(untyped > 0 ? { untyped, untypedAt } : {}),
      ...(cannotHold > 0 ? { cannotHold } : {}),
      ...(misfit > 0 ? { misfit } : {}),
      ...(inMacros > 0 ? { inMacros } : {}),
      ...(ruledOutAt ? { ruledOutAt } : {}),
    }, ...readMacros };
  }
  /*
   * An arrow drawn at a **type** is a different mistake and not this one
   * (#324 counts it separately). `Renderer.paint()` reaches the Renderer box
   * by any ordinary reading, and only something that runs can be called -- so
   * a near miss is only a near miss when every name the head stands for is
   * itself a routine in that file.
   */
  if (!to.names.every((name) => isRoutine(to.source, name, to.language))) {
    return { why: "reaches-the-file" };
  }
  return { reached: {
    routine: from.routine, line, sites, reached,
    ...(untyped > 0 ? { untypedAt } : {}),
    ...(inMacros > 0 ? { inMacros } : {}),
    ...(ruledOutAt ? { ruledOutAt } : {}),
  }, ...readMacros };
}

/**
 * What a class at the head of `@calls` is asked (#374): does the tail call
 * anything the class declares, and was every call it makes accounted for?
 *
 * "main calls Parser" is true when main creates a Parser or calls one of its
 * methods. Creating one is `@builds`' reading, and `drift.ts` asks it; this
 * is the other half. A call is the class's own when it comes to rest at a
 * routine whose holder is the class -- its body in TypeScript and Python, an
 * `impl` of it in Rust, in whatever file that `impl` is in. Before this, a
 * class was only ever reached by a call landing in its own *file*, so
 * `Parser::new()` from an `impl` two files away read as "never calls it".
 *
 * `closed` means every call was placed and none can be the class's: that is
 * one half of an accusation, and never the whole. A call that could still
 * run one of the class's routines keeps it `open` -- through a trait's
 * declaration, onto another class's method when the class has a base
 * (`inherits`), or onto a routine two holders in that file share.
 */
export type TypeCallsReading =
  | { verdict: "confirmed"; evidence: CallsEvidence }
  | {
    verdict: "closed"; sites: number; line: number;
    /** Where a call was ruled out by the name it calls alone: a compiler is asked about each before a red shows. */
    untypedAt?: Array<{ start: number; end: number }>;
    /** Closed on rustc's own list of the tail's calls, which no text doubt reopens (batch 7, rule 7). */
    exact?: true;
  }
  | { verdict: "open"; why: CallsNotClosed };

export function callsIntoType(
  from: CallSide & { routine: string },
  to: CallSide & { names: string[] },
  /** The class names a base, so another class's method may be one it inherits. */
  inherits: boolean,
): TypeCallsReading {
  const reading = callSitesIn(from);
  if (!reading.read) return { verdict: "open", why: "unreadable" };
  let bodies = reading.bodies.filter((body) => body.routine === from.routine);
  /*
   * A class at the tail too: read through the routines written inside it, or
   * inside a Rust `impl` of it in this file -- #346's reading. It closes only
   * when the class's own code is the whole of what it runs (#459's
   * `typeTailOf`: every routine, the type-level code, no base written
   * elsewhere, in Rust every `impl` across the crate); a Rust trait is read
   * through its default methods. Otherwise it confirms and never accuses.
   */
  const typeTail = bodies.length === 0;
  if (typeTail) {
    const spans = typeSpans(from.source, from.language, from.routine);
    bodies = reading.bodies.filter((body) => spans.some(([first, last]) => first <= body.line && body.line <= last));
    if (typeTailOf(from.source, from.language, from.routine)) {
      const own = ownBodies(from);
      if (own.read) bodies = own.bodies;
    }
  }
  if (bodies.length === 0) return { verdict: "open", why: "routine-not-found" };
  const names = new Set(to.names);
  let why: CallsNotClosed | undefined;
  /*
   * The first wall wins, except that one a compiler can take down outranks
   * one it cannot. This reading confirms from a single call, so a value whose
   * type a compiler can give is still a way to green while `x()(n)` (#400) is
   * not -- and a live check starts a compiler only for the reason it is
   * shown. A call nothing names, written before the one that confirms, left
   * a correct class arrow unconfirmed.
   */
  const answerable = (one: CallsNotClosed | undefined) => one === "receiver" || one === "abstract-receiver";
  const stopped = (one: CallsNotClosed): void => { if (!why || (!answerable(why) && answerable(one))) why = one; };
  let sites = 0;
  let hooked: boolean | undefined;
  const untypedAt: Array<{ start: number; end: number }> = [];
  /*
   * A call by a name the class does not declare is not a call of anything the
   * class declares (rule 1): `x.startswith(d)` cannot be a method of a class
   * that, with every base this repository writes, declares no `startswith`.
   * The place is kept, for a compiler to be asked before a red shows.
   */
  const named = (site: CallSitePlaced): boolean => {
    if (!runsItsOwnName(site, from, to)) return false;
    if (site.nameAt) untypedAt.push(site.nameAt);
    return true;
  };
  for (const body of bodies) {
    for (const site of body.sites) {
      sites += 1;
      if (site.file === undefined) {
        /*
         * Only a method call on a value nobody could type. A function value
         * (`handler(x)`) may hold one of the class's *methods*, which the name
         * says nothing about: no rule here for it.
         */
        if (site.why === "receiver" && !site.handsOn && named(site)) continue;
        stopped(site.why ?? "unplaced"); continue;
      }
      if (site.byName && (hooked ??= runsOnRead(to, to.names))) { stopped("dynamic"); continue; }
      if (site.concrete === false) { if (named(site)) continue; stopped("abstract-receiver"); continue; }
      if (site.overridden) { if (named(site)) continue; stopped("overridden"); continue; }
      const landed = site.file === to.file ? to
        : site.file === from.file ? from
          : from.open?.(site.file);
      if (site.declaredAs === undefined || !landed) {
        if (site.file === to.file) stopped("reaches-the-file");
        /*
         * A call a compiler placed outside the repository, on a library type's method -- `file.write(..)`
         * with `file: IO[str]` -- runs the class's own `write` when the class is a kind of that library type and writes one.
         * rich's `NullFile(IO[str])` is; found by calls recorded at run time. Kept a doubt, as the answer key keeps it.
         * Only a call on a value: `new Map()` makes a Map, and runs nothing of a class that extends Map.
         */
        else if (site.file === EXTERNAL_RECEIVER && site.name && site.receiver
          && to.names.some((name) => overridesALibraryMethod(to, name, site.name.replace(/^(#|r#)/, "")))) {
          stopped("abstract-receiver");
        }
        continue;
      }
      let holders = holdersOfRoutine(landed.source, landed.language, site.declaredAs);
      /*
       * A compiler said which declaration the call landed on (rule 2): two
       * classes of one file sharing a method's name are no longer one answer.
       */
      if (site.declaredIn !== undefined) {
        const exact = holders.filter((one) => one.name === site.declaredIn);
        if (exact.length > 0 && exact.length < holders.length) holders = exact;
      }
      /*
       * The class's own, by name *and* by where the name comes from: its own
       * file, or a file that imports it from there -- `impl Parser` two files
       * away does, with `use crate::parser::Parser`. A holder that only
       * shares the name, like clap's `Flag::Command` beside the struct
       * `Command`, or one reached through a re-export this cannot follow, is
       * a doubt and never a confirmation.
       */
      const spelt = holders.filter((one) => one.name !== undefined && names.has(one.name));
      const sure = site.file === to.file || spelt.every((one) => importsFrom(landed, one.name!, to.file));
      if (spelt.length > 0 && spelt.length === holders.length && sure) {
        return { verdict: "confirmed", evidence: {
          name: site.declaredAs, inside: from.routine, line: site.line, wrote: site.name,
        } };
      }
      if (spelt.length > 0) { stopped("reaches-the-file"); continue; }
      if (!site.receiver) continue;
      if (holders.some((one) => one.dispatched)) { stopped("abstract-receiver"); continue; }
      // Landed, on a compiler's word, in a class the head does not derive from: not a method the head inherits.
      if (site.declaredIn !== undefined && holders.length > 0 && holders.every((one) => one.name === site.declaredIn)
        && to.names.every((name) => name !== site.declaredIn && lineageWhole(to, name) && !lineageOf(to, name).has(site.declaredIn!))) continue;
      if (inherits && holders.some((one) => one.name !== undefined)) { if (named(site)) continue; stopped("inherits"); }
    }
  }
  /*
   * rustc's list of the tail can close what the text could not (batch 7,
   * rule 7); it never reopens a reading the text closed. For a struct at the
   * tail this is the one way it closes at all.
   */
  const byRustc = closedByRustc(from, to);
  if (byRustc) return byRustc;
  // A class at the tail closes when its own code is the whole of what it runs (rule 6).
  if (!why && typeTail) {
    const tail = typeTailOf(from.source, from.language, from.routine);
    const notWhole = tail ? tail.notWhole ?? (from.language === "rust" ? crateNotWhole(from, tail) : undefined) : "tail-elsewhere" as const;
    if (notWhole) return { verdict: "open", why: notWhole };
    return { verdict: "closed", sites, line: tail!.line, ...(untypedAt.length > 0 ? { untypedAt } : {}) };
  }
  if (why || typeTail) return { verdict: "open", why: why ?? "routine-not-found" };
  return { verdict: "closed", sites, line: bodies[0]!.line, ...(untypedAt.length > 0 ? { untypedAt } : {}) };
}

/**
 * Rule 7 (batch 7): a Rust type at the head, and rustc built the tail. Its
 * list of the tail's calls is after every macro, with every receiver typed,
 * and a call of anything the type has -- its own function, a trait's method
 * on it, an operator, a conversion, a library routine handed one of it -- is
 * written on the line that makes the call with the type's name on it:
 * `Widget::run(..)`, `<Widget as ToString>::to_string(..)`,
 * `Iterator::collect::<Vec<Widget>>(..)`. So when no call line names the
 * type, none of the tail's calls is the type's, whatever the text could not
 * place. A type named off those lines -- a local's type, a return type --
 * runs nothing. The name alone is never enough: `w.to_string()` runs code
 * written for Widget although Widget declares no `to_string`, and its line
 * says `Widget`.
 *
 * Still a doubt: a call of a value (a function handed in); a call through a
 * type parameter, `dyn` or `impl Trait` by a name the type declares (or when
 * what it declares cannot be read); a value going out of scope when the type
 * writes `Drop`; a `const` or `static` inside the tail, built before the
 * program runs and in no body's list. And no answer unless the list is
 * `exact` (`compiledBodiesFor`): a rustc that printed calls in another shape
 * would leave this quiet.
 */
function closedByRustc(
  from: CallSide & { routine: string },
  to: CallSide & { names: string[] },
): TypeCallsReading | undefined {
  if (from.language !== "rust" || to.language !== "rust") return undefined;
  const compiled = compiledBodiesFor(from, to.names);
  if (!compiled || !compiled.exact || compiled.bodies.length === 0) return undefined;
  /*
   * Code a `#[cfg]` switched off is in no list, and it can run the type's own
   * code without naming the type: `w.run()`, `a == b`, a value dropped
   * (batch 8). The regions `compiledBodiesFor` lets through name no head, so
   * for a type they say nothing either way: no answer -- unless the region
   * runs nothing at all (`regionRuns`: names, paths, literals).
   */
  if (compiled.unbuilt.some((region) => region.runs)) return undefined;
  const tailText = ownNodes(from).map((node) => node.text).join("\n");
  if (/\b(const|static)\s+[A-Z_][A-Z0-9_]*\s*:/.test(tailText)) return undefined;
  const bare = (through: string) => through.replace(/^&(?:mut )?/, "").replace(/^'\w+ /, "");
  const dispatched = (through: string): boolean => /^(?:dyn|impl) /.test(bare(through)) || bare(through).startsWith("<")
    || compiled.generics.has(bare(through).match(/^[A-Za-z_]\w*/)?.[0] ?? "");
  for (const body of compiled.bodies) {
    if (to.names.some((name) => body.callWords.has(name))) return undefined;
    if (body.calls.some((call) => call.kind === "opaque")) return undefined;
    if (body.drops > 0 && to.names.some((name) => rustTypeMayDeclare(from, to, name, ["drop"]) !== false)) return undefined;
    for (const call of body.calls) {
      if (call.kind !== "named" || call.through === undefined || !dispatched(call.through)) continue;
      if (to.names.some((name) => rustTypeMayDeclare(from, to, name, [call.name]) !== false)) return undefined;
    }
  }
  const tail = typeTailOf(from.source, from.language, from.routine);
  const first = tail?.line ?? routinesNamed(from.source, from.routine, "rust").routines[0];
  return {
    verdict: "closed",
    sites: compiled.bodies.reduce((sum, body) => sum + body.calls.length, 0),
    line: typeof first === "number" ? first : first ? lineOf(from.source, first.startIndex) : 1,
    exact: true,
  };
}

/** What every `impl` in one crate declares, by the type it is for: read once per crate. */
interface CrateImpls {
  members: Map<string, Set<string>>;
  /** The names of the routines each type's `impl`s write. */
  routines: Map<string, string[]>;
  /** Types with a macro inside one of their `impl`s, which may write any member. */
  macroImpl: Set<string>;
  /** The text of each macro written where an item goes: one naming a type may write an `impl` of it. */
  itemMacros: string[];
  /** A crate file could not be read: nothing is known. */
  unread: boolean;
}

const crateImpls_ = new WeakMap<object, CrateImpls>();

/**
 * Whether a Rust type may declare a member called one of `called`, in the
 * sense the answer key counts: an item of an `impl` of it anywhere in its
 * crate (inherent or a trait's), or a method a std derive on it writes.
 * `"unknown"` when that cannot be read: a derive or attribute that may write
 * anything, a macro inside an `impl` of it or one naming it where an item
 * goes, no list of the crate's files.
 *
 * Rule 7's question put to `typeMayDeclare`, the same reading rule 1 uses,
 * over the crate's index of `impl`s (`crateImplsOf`), which is built once per
 * crate, never per arrow: the prototype re-read every `impl` of the crate for
 * each arrow, and one referee took twice as long for it.
 */
function rustTypeMayDeclare(
  from: CallSide,
  to: CallSide,
  type: string,
  called: readonly string[],
): boolean | "unknown" {
  const crate = from.compiled?.();
  if (!crate) return "unknown";
  const may = typeMayDeclare(to, type, [...called], () => crate.files);
  return "unknown" in may ? "unknown" : may.declares;
}

function crateImplsOf(files: CrateFiles, side: TypeSide): CrateImpls {
  const known = crateImpls_.get(files);
  if (known) return known;
  const index: CrateImpls = { members: new Map(), routines: new Map(), macroImpl: new Set(), itemMacros: [], unread: false };
  for (const file of files) {
    const source = file === side.file ? side.source : side.open?.(file)?.source;
    const tree = source === undefined ? undefined : parseSource(source, "rust");
    if (!tree) { index.unread = true; break; }
    const visit = (node: Node): void => {
      if (parametersOf(node)) return;
      if (node.type === "macro_invocation") { index.itemMacros.push(node.text); return; }
      if (node.type === "impl_item") {
        const type = implTypeName(node);
        const body = node.childForFieldName("body");
        if (type) {
          const members = index.members.get(type) ?? new Set<string>();
          for (const item of body ? namedKids(body) : []) {
            if (item.type === "macro_invocation") index.macroImpl.add(type);
            const name = item.childForFieldName("name")?.text;
            if (name) members.add(name.replace(/^r#/, ""));
          }
          index.members.set(type, members);
          index.routines.set(type, [...(index.routines.get(type) ?? []), ...typeRoutineNames([node])]);
        }
        return;
      }
      for (let at = 0; at < node.childCount; at += 1) {
        const child = node.child(at);
        if (child) visit(child);
      }
    };
    visit(tree.rootNode);
  }
  crateImpls_.set(files, index);
  return index;
}

/** The 1-based lines a type's own code spans: its declaration, and each Rust `impl` of it in this file. */
function typeSpans(source: string, language: Language, type: string): Array<[number, number]> {
  const tree = parseSource(source, language);
  if (!tree) return [];
  const spans: Array<[number, number]> = [];
  each(tree.rootNode, (node) => {
    const own = node.childForFieldName("name");
    const typed = node.childForFieldName("type");
    const isType = own?.childCount === 0 && own.text === type
      && !parametersOf(node) && !node.childForFieldName("value");
    let impl = false;
    if (!own && typed && node.childForFieldName("body")) {
      let inner = typed;
      for (let next = inner.childForFieldName("type"); next; next = next.childForFieldName("type")) inner = next;
      impl = (inner.childForFieldName("name") ?? inner).text === type;
    }
    if (isType || impl) spans.push([lineOf(source, node.startIndex), lineOf(source, node.startIndex + node.text.length)]);
  });
  return spans;
}

/* ------------------------------------------- a class or struct as the caller (#459) */

/**
 * A class or struct at the tail of an arrow: "Controller calls print_input".
 *
 * Before #459 the reader took the tail for a routine and nothing else. A
 * class has no call list of its own, so every arrow drawn from one -- right
 * or wrong -- came back "not sure": 10 / 23 / 37 wrong arrows on main /
 * holdout / holdout-b that nothing could catch.
 *
 * The meaning is the answer key's since #346: a class calls B when code of
 * its own does -- a method, the constructor, a field initializer, in Rust
 * the methods of each `impl` of it. So the tail is read as that code, found
 * **by position**: the routines written inside the declaration (and, in
 * Rust, inside each `impl` of the type in this file), never every routine
 * that shares a method's name. The October prototype read them by name and
 * confirmed a wrong arrow on fd, whose `walk.rs` has both `WorkerState::scan`
 * and a free function `scan`.
 *
 * What the reading cannot see is in `notWhole`: code the class runs and does
 * not write. A confirmation never needs it; a red always does.
 */
interface TypeTail {
  /** The declaration, each Rust `impl` of it in this file, then each base this file declares that it inherits from. */
  nodes: Node[];
  /** The 1-based line the type is declared on. */
  line: number;
  /** Every routine written inside `nodes`, as `callSitesIn` keys its bodies: name and opening line. */
  owns: Set<string>;
  routines: Node[];
  /** The `impl` blocks among `nodes` (Rust). */
  impls: Node[];
  /** What the source alone shows the reading is missing. Rust's crate-wide part is `crateNotWhole`'s. */
  notWhole?: Extract<CallsNotClosed, "tail-inherits" | "tail-decorated" | "tail-elsewhere">;
}

/** The declarations a tail can be read through: a class, or a Rust struct, enum or union. Never an interface, a trait or an alias -- none of those has code of its own. */
const TYPE_TAIL = /^(class_declaration|abstract_class_declaration|class_definition|struct_item|enum_item|union_item)$/;

const ownKey = (routine: string, line: number) => `${routine}\u0000${line}`;

const typeTails_ = new WeakMap<Tree, Map<string, TypeTail | null>>();

/**
 * The type `name` names in this file, read as a caller -- or `undefined`
 * when the name is not exactly one class or struct here and nothing else:
 * a routine, a value, an interface merged with a class, two structs of that
 * name in two modules. Each of those keeps the reading it had before.
 */
function typeTailOf(source: string, language: Language, name: string): TypeTail | undefined {
  const tree = parseSource(source, language);
  if (!tree) return undefined;
  const known = typeTails_.get(tree) ?? new Map<string, TypeTail | null>();
  typeTails_.set(tree, known);
  if (!known.has(name)) known.set(name, readTypeTail(tree, source, language, name) ?? null);
  return known.get(name) ?? undefined;
}

/**
 * What a class at the tail runs and does not write (`TypeTail.notWhole`), for
 * `@builds` read by name (batch 8): `"whole"` when nothing, `undefined` when
 * the name is not read as one class here.
 */
export function typeTailUnwritten(source: string, language: Language, name: string): TypeTail["notWhole"] | "whole" | undefined {
  const tail = typeTailOf(source, language, name);
  return tail ? tail.notWhole ?? "whole" : undefined;
}

/** The one declaration of `name` in this file, when it is a class or a struct and nothing else is declared under that name. */
function typeDeclaration(tree: Tree, name: string): Node | undefined {
  const found: Node[] = [];
  let other = false;
  each(tree.rootNode, (node) => {
    if (node.type === "impl_item" || declarationName(node)?.text !== name) return;
    if (TYPE_TAIL.test(node.type)) { found.push(node); return; }
    // A Rust trait is read as a caller through the default bodies it writes, as the answer key reads it (#346).
    if (node.type === "trait_item") { found.push(node); return; }
    // Something else declared under the name: a routine, a value, an interface, a variant. Not a use of it (`Reader { n: 0 }`).
    if (parametersOf(node) || node.childForFieldName("value") || node.childForFieldName("right")
      || /(declaration|_item|_definition|_signature|^enum_variant)$/.test(node.type)) other = true;
  });
  return !other && found.length === 1 ? found[0] : undefined;
}

function readTypeTail(tree: Tree, source: string, language: Language, name: string): TypeTail | undefined {
  const declaration = typeDeclaration(tree, name);
  if (!declaration) return undefined;
  const nodes = [declaration];
  const impls: Node[] = [];
  if (language === "rust") {
    each(tree.rootNode, (node) => {
      if (node.type === "impl_item" && implTypeName(node) === name) impls.push(node);
    });
    nodes.push(...impls);
  }
  let notWhole: TypeTail["notWhole"];
  const doubt = (why: NonNullable<TypeTail["notWhole"]>) => { notWhole ??= why; };

  const bindings = bindingsIn(source, language);
  if (!bindings) return undefined;
  if (language === "rust") {
    for (const item of [declaration, ...impls]) if (!inertAttributes(item)) doubt("tail-decorated");
    if (itemMacroNames(tree.rootNode, name)) doubt("tail-decorated");
  } else {
    // The class and each base this file declares for it, up the chain.
    const seen = new Set<string>([name]);
    for (let at = 0; at < nodes.length && at < 8; at += 1) {
      const one = nodes[at]!;
      if (!undecorated(one, language, bindings)) doubt("tail-decorated");
      for (const base of basesOf(one, language)) {
        if (base.kind === "plain") continue;
        if (base.kind === "local" && !seen.has(base.name)) {
          const declared = typeDeclaration(tree, base.name);
          if (declared) { seen.add(base.name); nodes.push(declared); continue; }
        }
        if (base.kind === "local" && seen.has(base.name)) continue;
        if (base.kind !== "other" && harmlessBase(base.name, language, bindings)) continue;
        doubt("tail-inherits");
      }
    }
    if (nodes.length > 8) doubt("tail-inherits");
    for (const type of seen) if (setFromOutside(tree.rootNode, nodes, type, language)) doubt("tail-elsewhere");
  }

  const routines: Node[] = [];
  const owns = new Set<string>();
  for (const node of nodes) {
    each(node, (inner) => {
      // `callSitesIn`'s own test for a body, so the two agree on what a routine is.
      const named = inner.type === "impl_item"
        ? inner.childForFieldName("type")
        : inner.childForFieldName("key") ? declarationName(inner) ?? null : inner.childForFieldName("name") ?? inner.childForFieldName("left");
      if (!named || named.childCount !== 0) return;
      const value = inner.childForFieldName("value");
      if (!(parametersOf(inner) ?? parametersOf(value))) return;
      if (!(inner.childForFieldName("body") ?? value?.childForFieldName("body"))) return;
      routines.push(inner);
      owns.add(ownKey(named.text, lineOf(source, inner.startIndex)));
    });
  }
  return { nodes, line: lineOf(source, declaration.startIndex), owns, routines, impls, ...(notWhole ? { notWhole } : {}) };
}

type BaseRead = { kind: "plain" } | { kind: "local"; name: string } | { kind: "name"; name: string } | { kind: "other" };

/**
 * What a class names as its bases, read off the declaration. TypeScript's
 * `extends` only -- an `implements` list names interfaces, which run
 * nothing. Python's `metaclass=` (any keyword) is code that runs when the
 * class is made, so it is `other`. A base that is a call (`Hooks(Plain)`, a
 * mixin) or a subscript other than a plain generic is `other` too.
 */
function basesOf(declaration: Node, language: Language): BaseRead[] {
  const bases: BaseRead[] = [];
  const nameOf = (node: Node): BaseRead => {
    // `Generic[T]`, `Base<T>`: the name before the type arguments.
    const held = node.type === "subscript" ? node.childForFieldName("value") : node;
    if (!held) return { kind: "other" };
    if (held.childCount === 0 && NAME_LEAF.test(held.type)) return { kind: "local", name: held.text };
    if (held.childForFieldName("attribute") || held.childForFieldName("property")) return { kind: "name", name: held.text };
    return { kind: "other" };
  };
  if (language === "python") {
    const list = declaration.childForFieldName("superclasses");
    for (const child of list ? namedKids(list) : []) {
      if (/comment/.test(child.type)) continue;
      if (child.childForFieldName("name") && child.childForFieldName("value")) { bases.push({ kind: "other" }); continue; }
      if (child.text === "object") { bases.push({ kind: "plain" }); continue; }
      bases.push(nameOf(child));
    }
    return bases;
  }
  for (const heritage of namedKids(declaration)) {
    for (const clause of namedKids(heritage)) {
      if (clause.type !== "extends_clause") continue;
      const value = clause.childForFieldName("value") ?? firstNamed(clause);
      bases.push(value ? nameOf(value) : { kind: "other" });
    }
  }
  return bases;
}

/**
 * Python modules whose classes are bases that run nothing of the repository's
 * -- abstract markers, typing's generics, enums -- beyond the class's own
 * methods, which are read.
 */
const HARMLESS_BASE_MODULES = /^(abc|typing|typing_extensions|enum|numbers|collections\.abc)(\.|$)/;

/**
 * A base that adds no code able to call into the repository: Python's
 * built-ins (`object`, `Exception`, `dict`), what `abc`, `typing` and
 * `enum` declare, JavaScript's globals (`Error`). Each can call back only
 * the class's own methods. A base resolving anywhere else -- a library's,
 * Django's `View`, a class in another file -- is code the checker did not
 * read, and a dynamic language's library can reach a repository's code by
 * name (settings strings, registries).
 */
function harmlessBase(written: string, language: Language, bindings: Bindings): boolean {
  if (language !== "python" && language !== "ts" && language !== "tsx" && language !== "js") return false;
  const [root, ...rest] = written.split(".");
  const imported = bindings.imported.get(root!);
  if (!imported) {
    return rest.length === 0 && !bindings.local.has(root!) && providedByLanguage(root!, language);
  }
  if (language !== "python") return false;
  const qualified = [imported.specifier, ...rest].join(".");
  return HARMLESS_BASE_MODULES.test(qualified);
}

/** Python decorators that write a class's methods from its own fields, and call nothing else of the repository's. */
const CODE_FROM_FIELDS = new Set([
  "dataclasses.dataclass", "functools.total_ordering", "typing.final", "typing_extensions.final",
  "typing.runtime_checkable", "typing_extensions.runtime_checkable", "enum.unique",
  "attr.s", "attr.attrs", "attr.define", "attr.frozen", "attr.mutable", "attr.dataclass",
  "attrs.define", "attrs.frozen", "attrs.mutable",
]);

/**
 * Whether nothing decorates the class itself, or only the code generators
 * above. A decorator can hand back another class altogether, whose code is
 * nowhere here. TypeScript's are all refused: `@Injectable()` and its kind
 * are a framework's, and a framework may call anything it is told to.
 */
function undecorated(declaration: Node, language: Language, bindings: Bindings): boolean {
  const decorators: Node[] = [];
  const holders = [declaration, parentOf(declaration)];
  for (const holder of holders) {
    if (!holder) continue;
    if (holder !== declaration && holder.type !== "decorated_definition" && holder.type !== "export_statement") continue;
    for (const child of namedKids(holder)) if (child.type === "decorator") decorators.push(child);
  }
  if (decorators.length === 0) return true;
  if (language !== "python") return false;
  return decorators.every((decorator) => {
    let written = firstNamed(decorator);
    if (written?.childForFieldName("arguments")) written = written.childForFieldName("function") ?? undefined;
    if (!written) return false;
    const [root, ...rest] = written.text.split(".");
    const imported = bindings.imported.get(root!);
    return imported !== undefined && CODE_FROM_FIELDS.has([imported.specifier, ...rest].join("."));
  });
}

/**
 * Whether code outside the class sets a member on it: `Dep.go = _go`,
 * `Dep.prototype.go = ..`, `setattr(Dep, ..)`, `Object.assign(Dep.prototype,
 * ..)`. That is a method of the class written somewhere its reading never
 * looks.
 */
function setFromOutside(root: Node, inside: Node[], type: string, language: Language): boolean {
  const within = (node: Node) => inside.some((one) => node.startIndex >= one.startIndex && node.endIndex <= one.endIndex);
  let set = false;
  each(root, (node) => {
    if (set || within(node)) return;
    if (ASSIGNS.has(node.type)) {
      const left = node.childForFieldName("left");
      const object = left?.childForFieldName("object") ?? left?.childForFieldName("value");
      if (object && (object.text === type || object.text.startsWith(`${type}.`))) set = true;
      return;
    }
    if (language !== "python" && node.childForFieldName("property")?.text === "prototype"
      && node.childForFieldName("object")?.text === type) {
      set = true;
      return;
    }
    const callee = node.childForFieldName("arguments") ? node.childForFieldName("function") : null;
    if (callee?.text === "setattr") {
      const first = namedKids(node.childForFieldName("arguments")!)[0];
      if (first?.text === type) set = true;
    }
  });
  return set;
}

/** The node holding this one, found from the top: tree-sitter's parent pointer is not part of `parse.ts`'s `Node`. */
function parentOf(node: Node): Node | undefined {
  let found: Node | undefined;
  const visit = (at: Node): void => {
    if (found || at.startIndex > node.startIndex || at.endIndex < node.endIndex) return;
    for (let index = 0; index < at.childCount; index += 1) {
      const child = at.child(index);
      if (!child) continue;
      if (child.id === node.id) { found = at; return; }
      visit(child);
    }
  };
  visit(node.tree.rootNode);
  return found;
}

/** Rust attributes that write no code: conditions, lints, layout, docs, and std's derives. */
const INERT_RUST_ATTRIBUTES = /^(cfg|doc|allow|warn|deny|forbid|expect|inline|must_use|repr|non_exhaustive|track_caller|cold|deprecated|automatically_derived|test|rustfmt::skip|clippy::.*|diagnostic::.*)$/;
const STD_DERIVES = new Set(["Debug", "Clone", "Copy", "PartialEq", "Eq", "PartialOrd", "Ord", "Hash", "Default"]);

/**
 * Whether every attribute on a Rust item -- written before it, and on
 * anything inside an `impl` -- writes no code. A derive from outside std
 * (`Serialize`, clap's `Parser`) writes an `impl` that calls what its field
 * attributes name; an attribute macro (`#[async_trait]`, `#[instrument]`)
 * rewrites the item.
 */
function inertAttributes(item: Node): boolean {
  const attributes: Node[] = [];
  const siblings = namedKids(parentOf(item) ?? item);
  for (let at = siblings.findIndex((one) => one.id === item.id) - 1; at >= 0; at -= 1) {
    const before = siblings[at]!;
    if (before.type === "attribute_item") attributes.push(before);
    else if (!/comment/.test(before.type)) break;
  }
  if (item.type === "impl_item") each(item, (node) => { if (node.type === "attribute_item") attributes.push(node); });
  return attributes.every((attribute) => {
    const inner = namedKids(attribute)[0];
    const path = inner ? firstNamed(inner) : undefined;
    if (!inner || !path) return false;
    if (path.text === "derive") {
      const list = namedKids(inner).find((one) => one.type === "token_tree");
      const names = list ? namedKids(list).map((one) => one.text.split("::").pop()!) : [];
      return names.length > 0 && names.every((one) => STD_DERIVES.has(one));
    }
    return INERT_RUST_ATTRIBUTES.test(path.text);
  });
}

/**
 * Whether a macro written where an item goes (not inside a routine) names the type: it may write an `impl` of it.
 *
 * Not std's `thread_local!` (batch 8): it declares `static`s and nothing
 * else, so a type it names is the type of a value it keeps -- rayon's
 * `WORKER_THREAD_STATE` holds a pointer to a `WorkerThread`. Unless the crate
 * writes a `macro_rules! thread_local` of its own.
 */
function itemMacroNames(root: Node, type: string): boolean {
  const word = wholeName(type);
  const ownThreadLocal = /\bmacro_rules!\s*thread_local\b/.test(root.text);
  const visit = (node: Node): boolean => {
    if (parametersOf(node)) return false;
    if (node.type === "macro_invocation") {
      const written = node.childForFieldName("macro")?.text.replace(/\s+/g, "") ?? "";
      if (!ownThreadLocal && /^(?:(?:::)?std::)?thread_local$/.test(written)) return false;
      return word.test(node.text);
    }
    for (let index = 0; index < node.childCount; index += 1) {
      const child = node.child(index);
      if (child && visit(child)) return true;
    }
    return false;
  };
  return visit(root);
}

/** Rust traits every crate has in scope, unwritten: their default methods are std's. */
const PRELUDE_TRAITS = new Set([
  "Clone", "Copy", "Default", "Drop", "Eq", "PartialEq", "Ord", "PartialOrd", "Iterator", "IntoIterator",
  "DoubleEndedIterator", "ExactSizeIterator", "Extend", "FromIterator", "From", "Into", "TryFrom", "TryInto",
  "AsRef", "AsMut", "Send", "Sync", "Sized", "Unpin", "Fn", "FnMut", "FnOnce", "ToString", "ToOwned",
]);

const crateScans_ = new WeakMap<object, Map<string, TypeTail["notWhole"] | null>>();

/**
 * What a Rust struct's reading misses across its crate: an `impl` of it, or
 * a macro naming it, in another file; a trait of this crate's with default
 * methods that it implements. And no answer at all without rustc's list of
 * the crate's files, because then "every impl" cannot be known.
 *
 * Traits from outside the crate are allowed: code outside a crate can reach
 * the crate's functions only through the type's own trait methods, which
 * are its `impl`s, which are read. Rust has no reflection to find one by
 * name. A trait whose origin the text does not settle is refused.
 */
function crateNotWhole(from: CallSide & { routine: string }, tail: TypeTail): TypeTail["notWhole"] {
  /*
   * rustc's list of the crate's modules where it built one; otherwise every
   * `.rs` file of the package, which holds them all unless a module is
   * pulled in from outside it (`#[path]`) or pasted in (`include!`) -- and
   * then nothing is said.
   */
  const crate = from.compiled?.();
  const listed = crate ? undefined : from.packageFiles?.();
  // Not built into the crate at all (a module a feature switches off): what rustc read says nothing about it.
  if (crate && !crate.files.has(from.file)) return "tail-elsewhere";
  const files = crate?.files ?? (listed?.includes(from.file) ? listed : undefined);
  if (!files || !from.open) return "tail-elsewhere";
  const scanned = crateScans_.get(files) ?? new Map<string, TypeTail["notWhole"] | null>();
  crateScans_.set(files, scanned);
  const key = `${from.file}\u0000${from.routine}`;
  if (scanned.has(key)) return scanned.get(key) ?? undefined;

  const word = wholeName(from.routine);
  const sources = new Map<string, string>([[from.file, from.source]]);
  for (const file of files) {
    if (file === from.file) continue;
    const source = from.open(file)?.source;
    if (source === undefined) { scanned.set(key, "tail-elsewhere"); return "tail-elsewhere"; }
    sources.set(file, source);
  }
  let verdict: TypeTail["notWhole"];
  if (!crate && [...sources.values()].some((source) => /#\s*\[\s*path\s*=|\binclude!\s*\(/.test(source))) verdict = "tail-elsewhere";
  for (const [file, source] of verdict ? [] : sources) {
    if (file === from.file || !word.test(source)) continue;
    const tree = parseSource(source, "rust");
    if (!tree) { verdict = "tail-elsewhere"; break; }
    let elsewhere = itemMacroNames(tree.rootNode, from.routine);
    each(tree.rootNode, (node) => { if (node.type === "impl_item" && implTypeName(node) === from.routine) elsewhere = true; });
    if (elsewhere) { verdict = "tail-elsewhere"; break; }
  }
  if (!verdict) {
    const bindings = bindingsIn(from.source, "rust");
    for (const impl of tail.impls) {
      const written = impl.childForFieldName("trait");
      if (!written) continue;
      const trait = (written.childForFieldName("type") ?? written).text.split("::").pop()!.replace(/<.*$/s, "");
      const declared = traitDefaults(sources, trait);
      if (declared === "defaults") { verdict = "tail-inherits"; break; }
      if (declared === "none") continue;
      const root = (written.childForFieldName("type") ?? written).text.split("::")[0]!.replace(/<.*$/s, "");
      const imported = bindings?.imported.get(root);
      if (!imported) {
        if (root === trait && PRELUDE_TRAITS.has(trait) && !bindings?.local.has(trait)) continue;
        if (/^(std|core|alloc)$/.test(root)) continue;
        verdict = "tail-inherits";
        break;
      }
      if (/^(std|core|alloc)::/.test(imported.specifier)) continue;
      if (filesFor(imported.specifier, from.imports).library) continue;
      verdict = "tail-inherits";
      break;
    }
  }
  scanned.set(key, verdict ?? null);
  return verdict;
}

/** Whether a trait of that name is declared in the crate, and if so whether any method has a default body. */
function traitDefaults(sources: Map<string, string>, trait: string): "defaults" | "none" | "not-here" {
  const word = wholeName(trait);
  let found = "not-here" as "defaults" | "none" | "not-here";
  for (const source of sources.values()) {
    if (!word.test(source)) continue;
    const tree = parseSource(source, "rust");
    if (!tree) return "defaults";
    each(tree.rootNode, (node) => {
      if (node.type !== "trait_item" || node.childForFieldName("name")?.text !== trait) return;
      if (found === "not-here") found = "none";
      each(node, (inner) => { if (parametersOf(inner) && inner.childForFieldName("body")) found = "defaults"; });
    });
    if (found === "defaults") return found;
  }
  return found;
}

/**
 * The calls a class or struct makes outside any routine of its own: a field
 * initializer (`size = new Map()`, `x = field(default_factory=list)`), a
 * static block, a decorator on a method (`@retry` runs `retry`), a Rust
 * associated constant. Placed exactly as a routine's are, and listed as one
 * more body of the type's, so an unplaced one keeps the reading open.
 */
function typeLevelBody(side: CallSide & { routine: string }, tail: TypeTail): BodyCallSites {
  const body: BodyCallSites = { routine: side.routine, line: tail.line, lines: 0, sites: [] };
  const bindings = bindingsIn(side.source, side.language);
  if (!bindings) {
    body.sites.push({ name: "", line: tail.line, why: "unplaced", receiver: false });
    return body;
  }
  const routines = new Set(tail.routines.map((one) => one.id));
  const place = (callee: Callee, at: Node, holder: Node) => {
    const called = valueCalled(callee, side, bindings, at, holder);
    body.sites.push(siteOf(called, side, at, placeOf(called, side, bindings, at, holder)));
  };
  for (const holder of tail.nodes) {
    const visit = (node: Node): void => {
      if (routines.has(node.id) || node.type === "attribute_item") return;
      if (node.type === "token_tree") {
        body.sites.push({ name: "", line: lineOf(side.source, node.startIndex), why: "macro", receiver: false });
        return;
      }
      if (node.type === "decorator") {
        const written = firstNamed(node);
        // `@name.setter` is property's own method on a routine of this class.
        const property = written?.childForFieldName("attribute")?.text;
        if (written && !written.childForFieldName("arguments") && !/^(setter|getter|deleter)$/.test(property ?? "")) {
          place(calleeOfNode(written), node, holder);
        }
      }
      const written = calleeOf(node) ?? constructedBy(node) ?? renderedBy(node);
      if (written) place(written, node, holder);
      for (let index = 0; index < node.childCount; index += 1) {
        const child = node.child(index);
        if (child) visit(child);
      }
    };
    visit(holder);
  }
  // A decorator on a method written inside the method's own node (TypeScript) is still not a call `callSitesIn` lists.
  for (const routine of tail.routines) {
    for (const child of namedKids(routine)) {
      if (child.type !== "decorator") continue;
      const written = firstNamed(child);
      if (written && !written.childForFieldName("arguments")) place(calleeOfNode(written), child, tail.nodes[0]!);
    }
  }
  return body;
}

/**
 * The tail's own bodies, placed: the routine's, or, for a class or struct
 * tail, every routine written inside it and its code outside them.
 */
function ownBodies(from: CallSide & { routine: string }): CallSitesReading {
  const tail = typeTailOf(from.source, from.language, from.routine);
  if (!tail) {
    const reading = callSitesIn(from, from.routine);
    return reading.read ? { read: true, bodies: reading.bodies.filter((body) => body.routine === from.routine) } : reading;
  }
  const reading = callSitesIn(from, (routine, line) => tail.owns.has(ownKey(routine, line)));
  if (!reading.read) return reading;
  return {
    read: true,
    bodies: [...reading.bodies.filter((body) => tail.owns.has(ownKey(body.routine, body.line))), typeLevelBody(from, tail)],
  };
}

/**
 * The nodes whose text is the tail's: the routines named so, or a class or
 * struct tail's declaration and `impl`s (and bases it reads), whole.
 */
function ownNodes(from: CallSide & { routine: string }): Node[] {
  return typeTailOf(from.source, from.language, from.routine)?.nodes
    ?? routinesNamed(from.source, from.routine, from.language).routines;
}

/**
 * Whether a call that came to rest in the head's file, on `landed`, cannot be
 * the head -- one more call placed somewhere else, and no reason to stop
 * (#430).
 *
 * Landing in the head's file used to end the question whatever it landed on.
 * But django's `resolve` calling `URLResolver.resolve` is not calling
 * `url_name`, an attribute nothing calls, and httpx's `Request(...)` is not
 * calling `Response.iter_text`. Three shapes cannot be the head:
 *
 *   the head is data        neither a routine nor a type: nothing calls it
 *   it landed on a class    making one runs that class's own code and what
 *                           it inherits here, never another class's routine
 *   the head is a type      and it landed on a routine written outside it,
 *                           or on a class that does not derive from it
 *
 * A routine landing on another routine is none of these: that is the near
 * miss (#329), and it keeps its own red. What landed has to be declared here
 * as a routine or as a type and nothing else, and must not be the head under
 * another name (`fetch = get`, `export { get as fetch }`, `{ error: log }`).
 */
function cannotBeTheHead(to: CallSide & { names: string[] }, landed: string): boolean {
  const { source, language } = to;
  const landedRoutine = isRoutine(source, landed, language);
  const landedType = isTypeName(source, landed, language);
  if (landedRoutine === landedType) return false;
  return to.names.every((head) => {
    if (aliases(source, head, landed)) return false;
    const headRoutine = isRoutine(source, head, language);
    const headType = isTypeName(source, head, language);
    if (headRoutine) return landedType && !runWhenMade(to, landed, head);
    if (headType) return !writtenInside(source, language, head, landed) && !(landedType && lineageOf(to, landed).has(head));
    return true;
  });
}

/**
 * Whether every routine the head's file declares under `name` is a plain
 * Python `def` that creates none of the head (#503): undecorated (or only
 * marked abstract, overloaded or final), not a dunder, its own body never
 * naming the head and never writing `cls`, `type`, `__class__`, `__new__`,
 * `copy`, `deepcopy` or `replace`. Nothing else in the file -- a class, or
 * an assignment at module or class level -- may carry the name.
 *
 * A call placed there runs a function, and only calling the class creates
 * one. httpx's `charset_encoding` calls `self.headers.get(..)`, a method of
 * the very `Headers` the arrow points at, on a value that already exists;
 * before, any call landing in the head's own file kept the arrow quiet.
 *
 * Every other shape stays a doubt: a classmethod or a staticmethod is how
 * Python spells another constructor, a dunder may be `__init__` or
 * `__call__`, any other decorator may hand back anything, and a routine that
 * may build a copy of the head is the head's own code making one, which
 * `@builds` stays quiet about rather than judge (#360). The placement names
 * the routine, not which of several same-named ones it is, so each must pass.
 */
function plainRoutinesOnly(to: CallSide & { names: string[] }, name: string): boolean {
  if (to.language !== "python" || DUNDER.test(name)) return false;
  const tree = parseSource(to.source, to.language);
  if (!tree) return false;
  const makes = new RegExp(`\\b(${to.names.map(escapeName).join("|")}|cls|type|__class__|__new__|copy|deepcopy|replace)\\b`);
  let plain = 0;
  let other = false;
  const visit = (node: Node, local: boolean): void => {
    let routine: Node | null = node.type === "function_definition" ? node : null;
    if (node.type === "decorated_definition") {
      const inner = node.childForFieldName("definition");
      if (inner?.type === "function_definition" && inner.childForFieldName("name")?.text === name) {
        for (let at = 0; at < node.childCount; at += 1) {
          const decorator = node.child(at);
          if (decorator?.type === "decorator" && !MARKS_ONLY.test(decorator.text)) other = true;
        }
        routine = inner;
      }
    }
    if (routine?.childForFieldName("name")?.text === name) {
      if (makes.test(routine.childForFieldName("body")?.text ?? "")) other = true;
      else plain += 1;
      return;
    }
    if (node.type === "class_definition" && node.childForFieldName("name")?.text === name) other = true;
    if (!local && assignsName(node, name)) other = true;
    const inside = local || node.type === "function_definition";
    for (let at = 0; at < node.childCount; at += 1) visit(node.child(at)!, inside);
  };
  visit(tree.rootNode, false);
  return plain > 0 && !other;
}

/** Decorators that only mark a routine and hand back the same function. */
const MARKS_ONLY = /^@\s*((abc\.)?abstractmethod|(typing\.)?(overload|override|final))\s*$/;

/** Whether this node is an assignment whose left side is the bare name. */
function assignsName(node: Node, name: string): boolean {
  if (node.type !== "assignment" && node.type !== "augmented_assignment") return false;
  const left = node.childForFieldName("left");
  return left !== null && left.childCount === 0 && left.text === name;
}

/**
 * Whether making a `type` can run `routine` without a call to it being
 * written: it is written inside the type's own code -- a constructor, a
 * `__post_init__`, a validator, a Rust `Drop` -- or held by the type or by
 * one of its bases declared in this file, or by a trait, whose method any
 * implementor may be running. A base declared in another file cannot hold a
 * routine of this one without importing it back.
 */
function runWhenMade(to: CallSide, type: string, routine: string): boolean {
  if (writtenInside(to.source, to.language, type, routine)) return true;
  const lineage = lineageOf(to, type);
  return holdersOfRoutine(to.source, to.language, routine)
    .some((one) => one.dispatched || (one.name !== undefined && lineage.has(one.name)));
}

/**
 * Whether `name` is written anywhere in a type's own code in this file: its
 * code, and not what is said about it (#460). pip's `BestCandidateResult`
 * names `find_best_candidate` in its docstring, and that sentence read as
 * code kept a body open on the chance that making one ran the routine it
 * describes.
 */
function writtenInside(source: string, language: Language, type: string, name: string): boolean {
  const lines = codeOnly(source, language).split("\n");
  const word = wholeName(name);
  return typeSpans(source, language, type)
    .some(([first, last]) => word.test(lines.slice(first - 1, last).join("\n")));
}

/**
 * Whether every declaration of `name` in a Rust file is an enum variant or a
 * struct, so a call of it builds a value and runs no function (#460). Any
 * other item of that name -- a function, a constant, a macro, an import --
 * and it may be what runs.
 */
function buildsAValueOnly(source: string, language: Language, name: string): boolean {
  if (language !== "rust") return false;
  const tree = parseSource(source, language);
  if (!tree) return false;
  let values = 0;
  let other = false;
  each(tree.rootNode, (node) => {
    if (other) return;
    if (node.type === "use_declaration" && wholeName(name).test(node.text)) { other = true; return; }
    if (declarationName(node)?.text !== name) return;
    if (node.type === "enum_variant" || node.type === "struct_item") values += 1;
    else other = true;
  });
  return values > 0 && !other;
}

const code_ = new WeakMap<Tree, string>();

/**
 * The source with every comment, and every string standing alone as a
 * statement -- a docstring, `"use strict"` -- blanked to spaces (#460).
 * Neither runs anything. Every other character keeps its place, so a line
 * is still the line it was.
 */
function codeOnly(source: string, language: Language): string {
  const tree = parseSource(source, language);
  if (!tree) return source;
  const known = code_.get(tree);
  if (known !== undefined) return known;
  const blank: Array<[number, number]> = [];
  each(tree.rootNode, (node) => {
    if (/comment$/.test(node.type)) blank.push([node.startIndex, node.endIndex]);
    else if (node.type === "expression_statement") {
      const parts = children(node).filter((one) => one.isNamed);
      if (parts.length === 1 && /^(string|concatenated_string)$/.test(parts[0]!.type)) blank.push([node.startIndex, node.endIndex]);
    }
  });
  let out = source;
  for (const [start, end] of blank) out = out.slice(0, start) + out.slice(start, end).replace(/[^\n]/g, " ") + out.slice(end);
  code_.set(tree, out);
  return out;
}

/** A type and every base it names that this file declares, followed up the chain. */
function lineageOf(side: CallSide, type: string): Set<string> {
  const seen = new Set<string>();
  const pending = [type];
  while (pending.length > 0) {
    const next = pending.pop()!;
    if (seen.has(next)) continue;
    seen.add(next);
    const read = declaredBases(side.source, next, side.language);
    if ("bases" in read) pending.push(...read.bases.map((base) => base.name));
  }
  return seen;
}

/**
 * Whether the type writes a member called `called` and is a kind of something declared outside the
 * repository (a library base or interface, a built-in, a base nothing places; in Rust any trait it implements), so a
 * call a compiler placed on the library's `called` may be running the type's.
 */
function overridesALibraryMethod(to: CallSide, type: string, called: string): boolean {
  const tree = parseSource(to.source, to.language);
  const bindings = bindingsIn(to.source, to.language);
  if (!tree || !bindings) return true;
  const { declarations, impls } = typeDeclNodes(tree, type);
  if (declarations.length === 0) return false;
  const members = declaredMemberNames([...declarations, ...impls], to.language);
  if (members && !members.has(called)) return false;
  if (to.language === "rust") return true;
  for (const declaration of declarations) {
    const bases = declaration.type === "interface_declaration" ? interfaceBases(declaration) : basesOf(declaration, to.language);
    // TypeScript's `implements` names what the class is a kind of, too.
    for (const heritage of namedKids(declaration)) {
      for (const clause of namedKids(heritage)) {
        if (clause.type !== "implements_clause") continue;
        for (const one of namedKids(clause)) bases.push({ kind: "local", name: (one.childForFieldName("name") ?? one).text.replace(/<.*$/s, "") });
      }
    }
    for (const base of bases) {
      if (base.kind === "other") return true;
      if (base.kind === "plain") continue;
      const root = base.name.split(".")[0]!;
      if (base.kind === "local" && typeDeclNodes(tree, base.name).declarations.length > 0) continue;
      const imported = bindings.imported.get(root);
      if (!imported) return true;
      const where = filesFor(imported.specifier, to.imports);
      if (where.library || !where.known || where.files.size === 0) return true;
    }
  }
  return false;
}

/**
 * Whether a value of the class `type` (declared on `side`) may be one of the head's classes: the same
 * class, a kind of it (the head is on its way up), or something the head is a kind of (so the value may be a head). A
 * way up that leaves the file for somewhere in the repository may lead anywhere, and is a yes.
 */
export function mayBeAKindOf(side: CallSide, type: string, head: CallSide, names: string[]): boolean {
  if (names.includes(type)) return true;
  const up = lineageOf(side, type);
  if (names.some((name) => up.has(name))) return true;
  if (names.some((name) => lineageOf(head, name).has(type))) return true;
  if (!lineageWhole(side, type)) return true;
  return names.some((name) => !lineageWhole(head, name));
}

/** Whether every base on a type's way up is declared in this file, so `lineageOf` is the whole of it (Rust has none). */
function lineageWhole(side: CallSide, type: string): boolean {
  if (side.language === "rust") return true;
  const tree = parseSource(side.source, side.language);
  const bindings = bindingsIn(side.source, side.language);
  if (!tree || !bindings) return false;
  for (const one of lineageOf(side, type)) {
    for (const declaration of typeDeclNodes(tree, one).declarations) {
      const bases = declaration.type === "interface_declaration" ? interfaceBases(declaration) : basesOf(declaration, side.language);
      for (const base of bases) {
        if (base.kind === "plain") continue;
        if (base.kind === "other") return false;
        if (base.kind === "local" && typeDeclNodes(tree, base.name).declarations.length > 0) continue;
        if (harmlessBase(base.name, side.language, bindings)) continue;
        const imported = bindings.imported.get(base.name.split(".")[0]!);
        if (imported && filesFor(imported.specifier, side.imports).library) continue;
        return false;
      }
    }
  }
  return true;
}

/** Whether this source binds `head` to `landed` under another name. */
function aliases(source: string, head: string, landed: string): boolean {
  const h = escapeName(head);
  const l = escapeName(landed);
  const [head_, landed_] = [`${NAME_START}${h}${NAME_END}`, `${NAME_START}${l}${NAME_END}`];
  return new RegExp(
    `${head_}\\s*(?::[^=;\\n]*)?=\\s*[\\w$.:]*${landed_}`
    + `|${landed_}\\s+as\\s+${head_}`
    + `|${head_}\\s*:\\s*[\\w$.:]*${landed_}`,
    "u",
  ).test(source);
}

/**
 * Whether a file imports `name` from `file`, as its own bindings and its
 * resolved imports say. A Rust file holding `impl Parser` counts `Parser` as
 * declared there as well as imported, so its binding is dropped as ambiguous;
 * its `use crate::parser::Parser` still resolved to a file, and that is read
 * instead.
 */
function importsFrom(side: { source: string; language: Language; imports: CallSide["imports"] }, name: string, file: string): boolean {
  const binding = bindingsIn(side.source, side.language)?.imported.get(name);
  if (binding !== undefined) return filesFor(binding.specifier, side.imports).files.has(file);
  return side.language === "rust"
    && side.imports.some((one) => one.file === file && one.specifier.split("::").pop()?.trim() === name);
}

/**
 * Who holds each routine of this name in a file: the class it is declared
 * in, or the type a Rust `impl` is for, and whether a call to it can run
 * some other type's instead -- a Rust trait's declaration, which is what a
 * call through `dyn Trait` or a default method comes to rest at. A routine at
 * the top of its file has no holder.
 */
function holdersOfRoutine(
  source: string,
  language: Language,
  routine: string,
): Array<{ name?: string; dispatched: boolean }> {
  const tree = parseSource(source, language);
  if (!tree) return [];
  const holders = holdersIn(tree.rootNode);
  return routinesNamed(source, routine, language).routines
    .filter((node) => parametersOf(node) ?? parametersOf(node.childForFieldName("value")))
    .map((node) => {
      const holder = holders.get(node.id);
      if (!holder) return { dispatched: false };
      let type = holder.childForFieldName("type");
      if (type) {
        // `impl<T> Parser<T>`, `impl crate::a::Parser`: the type's own name.
        for (let inner = type.childForFieldName("type"); inner; inner = inner.childForFieldName("type")) type = inner;
        const name = type.childForFieldName("name") ?? type;
        return { name: name.text, dispatched: false };
      }
      const name = holder.childForFieldName("name")?.text;
      return { ...(name !== undefined ? { name } : {}), dispatched: language === "rust" };
    });
}

/**
 * Whether a name is declared here as a type -- a class, a struct, an enum,
 * an interface, a trait -- and as nothing else (#374). By structure, as
 * `parse.ts` reads a grammar: a declaration with a `body` and no
 * `parameters`. A function has parameters; a field, a constant, a type alias
 * and the last segment of a `use` path have no body. A Rust unit struct
 * (`struct S;`) has none either, and stays on the routine reading.
 *
 * Inside a routine, only one whose body holds a routine counts:
 * `Parser { depth: 1 }` is a struct literal with a `name` and a `body` of its
 * own, and a board's ref at a file that only builds one read it as the class
 * (#362 met the same shape), while nest builds a whole class inside a
 * function and it is still a class.
 */
export function isTypeName(source: string, name: string, language: Language): boolean {
  const tree = parseSource(source, language);
  if (!tree) return false;
  let types = 0;
  let other = 0;
  const visit = (node: Node, inRoutine: boolean): void => {
    const named = node.childForFieldName("name");
    const routine = parametersOf(node) !== null;
    if (named && named.childCount === 0 && named.text === name) {
      if (node.childForFieldName("body") && !routine && (!inRoutine || holdsRoutines(node))) types += 1;
      else if (routine || node.childForFieldName("value")) other += 1;
    }
    for (let index = 0; index < node.childCount; index += 1) {
      const child = node.child(index);
      if (child) visit(child, inRoutine || routine);
    }
  };
  visit(tree.rootNode, false);
  return types > 0 && other === 0;
}

/**
 * Whether a name is declared as something that runs, rather than as a type
 * that has running things inside it.
 *
 * `routinesNamed` deliberately answers yes for a class or an `impl` block,
 * because a box drawn at a type is asked about through its methods. This asks
 * the narrower question #329 needs: the declaration itself takes parameters.
 * The test is `parse.ts`'s own -- a routine is a declaration with a
 * `parameters` field, in every grammar here -- rather than a list of node
 * names one language spells differently.
 */
function isRoutine(source: string, name: string, language: Language): boolean {
  const { routines } = routinesNamed(source, name, language);
  return routines.some((node) => Boolean(
    parametersOf(node)
    ?? parametersOf(node.childForFieldName("value")),
  ));
}

const runs_ = new WeakMap<Tree, Map<string, boolean>>();

/**
 * Whether calling `name` may run a declaration the text can point at -- `false`
 * only where the text declares it as a value, and not as a routine or a class
 * (#402).
 *
 * `const M = memo(Widget)` holds whatever `memo` handed back, and `M()` or
 * `<M />` runs that -- `Widget`, through code nobody here can read. Placed at
 * the file that declares `M`, the call read as reaching nothing but that
 * file, and a correct arrow at `Widget` was refuted. No list of wrappers: what
 * the name is declared as is the whole of the question, by structure -- a
 * declaration whose `value` (Python: `right`) is not itself a routine.
 *
 * Declared, and not merely bound. `bindingsIn` is generous on purpose and
 * counts a name a pattern binds -- Rust's `Ok(v) =>` -- as this file's, and
 * "not a routine nor a class" took `Ok(...)` for a value the first time, on
 * the bench (serde_json's `Serializer`).
 */
function runsWhenCalled(source: string, name: string, language: Language): boolean {
  const tree = parseSource(source, language);
  if (!tree) return true;
  const known = runs_.get(tree) ?? new Map<string, boolean>();
  runs_.set(tree, known);
  let runs = known.get(name);
  if (runs === undefined) {
    let value = false;
    each(tree.rootNode, (node) => {
      if (value) return;
      const named = node.childForFieldName("name") ?? node.childForFieldName("left");
      if (!named || named.childCount !== 0 || named.text !== name) return;
      const held = node.childForFieldName("value") ?? node.childForFieldName("right");
      if (held && !parametersOf(held)) value = true;
    });
    runs = !value || isRoutine(source, name, language) || isTypeName(source, name, language);
    known.set(name, runs);
  }
  return runs;
}

/**
 * Whether what a file exports as its default runs when called (#402): a
 * routine or a class written there, or a name declared as one. `export
 * default memo(Widget)` is a value somebody built. A file with no default
 * written as an expression -- `export default function f() {}` is a
 * declaration, and a language without default exports has none -- answers
 * yes, as before.
 */
function defaultExportRuns(source: string, language: Language): boolean {
  const tree = parseSource(source, language);
  if (!tree) return true;
  for (const node of children(tree.rootNode)) {
    const value = node.type === "export_statement" ? node.childForFieldName("value") : null;
    if (!value) continue;
    if (parametersOf(value) || value.childForFieldName("body")) return true;
    if (value.childCount === 0) return runsWhenCalled(source, value.text, language);
    return false;
  }
  return true;
}

/* ------------------------------------------- one body's call sites (#217) */

/**
 * Why one call site could not be placed. The same vocabulary `resolves` uses.
 *
 * Deliberately the same words rather than a private set: the question below is
 * a different question asked of the same reader, and a reason that does not
 * appear in `CallsWithheld` would be a reason `@calls` could never report.
 */
export type SiteUnresolved = Extract<
  CallsWithheld,
  "computed" | "dynamic" | "receiver" | "unbound" | "local-callee" | "ambiguous" | "unplaced"
  | "elsewhere" | "macro"
>;

/** One call written in a body, and whether the reader can say what it reaches. */
export interface CallSitePlaced {
  /** The callee as written, empty when the name is not in the text. */
  name: string;
  /** 1-based, in the file the call was written in. */
  line: number;
  /** The file the callee was placed in, when it was placed. */
  file?: string;
  /** Why it was not placed. Absent exactly when `file` is present. */
  why?: SiteUnresolved;
  /**
   * Whether this call went through `resolveReceiver` at all -- `x.foo()`,
   * not a bare `foo()`. Without this, a `why` tally cannot be checked
   * against what a resolver actually answered: a bare unimported call and a
   * receiver call land in the same `unbound`/`unplaced` buckets, and
   * comparing a resolver's own query count against the combined bucket
   * always looks like a huge unexplained gap that is really just the wrong
   * population being compared.
   */
  receiver: boolean;
  /**
   * The method name's own byte range -- `foo` in `x.foo()` -- present
   * exactly when `receiver` is true. Lets a caller ask an independent
   * checker what the call itself resolves to, separately from how this
   * reader placed it: the safety measurement a `receiver`-based verdict
   * needs before anything may accuse on the strength of one.
   */
  memberAt?: { start: number; end: number };
  /**
   * The called name's own byte range -- `paint` in `paint()`, `x.paint()` and
   * `this.paint()` alike -- and absent for a computed call, whose name is not
   * in the text. Equal to `memberAt` on a receiver call.
   *
   * `@accesses` (#255) stays quiet when a function the body calls reads the
   * member, and finding that function means asking a checker "go to
   * definition" here. #254's measurement had only `memberAt`, so for a bare
   * call it searched the line again with a regex; the tree already had the
   * node.
   */
  nameAt?: { start: number; end: number };
  /**
   * The name the callee is declared under **where it comes to rest** -- the
   * far side's own spelling, not the one written at the call site (#329).
   *
   * `import { render as r }` and `r()` gives `render` here. So does a
   * re-export that renames on the way through. Present only where a
   * declaration was actually read at the resting file; a file nobody could
   * open, a specifier placed without finding the declaration, or an import
   * form that names the far side nothing (a default import) all leave it
   * unsaid, because the honest answer there is that the text does not say.
   *
   * The distinction is the whole of #329: a call placed in the head's file
   * is either the arrow's routine under another spelling -- which is a
   * correct arrow -- or a different routine that happens to live next door,
   * which is a wrong one. Without this they are one answer.
   */
  declaredAs?: string;
  /**
   * Whether this site's `file` came from a `resolveReceiver` answer whose
   * type is a concrete class -- `false` for an interface, an abstract class,
   * or a bare type parameter, `undefined` when the placement did not go
   * through that question at all (a bare name, an ordinary import, `external`,
   * the weaker `type`-name fallback).
   *
   * #233's guard: a closed-body absence accusation may not rest on any site
   * where this is `false`, because the file the type is declared in is not
   * necessarily the file the method actually reached at runtime lives in
   * (docs/claim-vocabulary.md item 14's own caveat).
   */
  concrete?: boolean;
  /**
   * The method this site was placed at is declared again by a class deriving
   * from the one holding it (#353), so the placement names one place the call
   * can run and not the only one. The same guard as `concrete: false`, for a
   * plain base class rather than an interface.
   */
  overridden?: boolean;
  /**
   * A Python `getattr`, `setattr`, `vars`, `globals` or `locals` whose result
   * goes nowhere it could be run (#431), placed outside the repository like
   * any library call. It can still run an attribute hook, so a head that is
   * one keeps it a doubt -- `runsOnRead`, asked where the head is known.
   */
  byName?: true;
  /**
   * Read out of a Rust macro's arguments (#471). rustc's list of a body is
   * after expansion, and a macro switched off by a feature (`log!` under
   * `#[cfg(feature = "logging")]`) drops its arguments from it: such a site
   * is not one the list must hold before it is trusted.
   */
  inMacro?: true;
  /**
   * A call nobody could place (`receiver`) that is handed a function of this
   * repository's: what it runs may be that function, whatever the name it
   * calls, so the name alone never rules it out.
   */
  handsOn?: true;
  /**
   * The value a call runs, as written -- `h` in `h(x)` and `h.call(t, x)`,
   * `this.run` (by `run`'s range) in `this.run(x)`, `table[k]` in
   * `table[k](x)`, `this` in `new this(x)` -- the range a compiler is asked
   * whether that value could be the head (`CallSide.calleeCanHold`). Absent
   * for a JSX tag, and for JavaScript's `x.call(..)` when nothing says what
   * `x` is.
   */
  calleeAt?: { start: number; end: number };
  /** What the call passes, and how its callee is written, where the node is a call written with arguments (`passesOf`). */
  passes?: CallPasses;
  /** What holds the routine a compiler placed this call at (`Placement.in`): rule 2 of the class-calls research. */
  declaredIn?: string;
  /**
   * For a `macro` site: where the macro call is written, and whether its
   * arguments were read as code (`readMacro`), each call in them a site of
   * its own. What `macroNeverRuns` reads the template of.
   */
  macro?: { at: { start: number; end: number }; read: boolean };
}

/** Every call site in one routine, placed or refused. */
export interface BodyCallSites {
  routine: string;
  /** 1-based line the routine opens on. */
  line: number;
  /** Lines the routine spans, so a report can weigh a closure by body size. */
  lines: number;
  sites: CallSitePlaced[];
  /**
   * A macro's tokens were read as code here and left no doubt (#471). Before,
   * every one was a doubt, and a Rust body holding one was judged by rustc's
   * list of it; `closedBodyRefutes` still is, wherever there is a list.
   */
  readMacros?: true;
}

export type CallSitesReading =
  | { read: true; bodies: BodyCallSites[] }
  | { read: false; why: Extract<CallsWithheld, "unreadable"> };

/**
 * Whether a forwarded name comes to rest on a file that declares it.
 *
 * `arrivesAt` asks whether a name reaches **one named** far end, which is the
 * question a claim asks. This asks the target-free version -- does it come to
 * rest anywhere at all -- and it is the stricter half of the closure question:
 * a barrel file that re-exports a name places the *specifier* without placing
 * the *declaration*, and counting that as placed would make a call set look
 * enumerable when the reader cannot name what is in it.
 *
 * Same budget as `arrivesAt` and the same shape of answer, so a chain of
 * barrels runs out into a doubt rather than into a claim.
 */
function comesToRest(
  name: string,
  file: string,
  side: CallSide,
  seen: Set<string>,
  depth = 0,
): Rest | undefined {
  if (seen.has(file) || depth >= FOLLOW_LIMIT) return undefined;
  seen.add(file);

  const opened = side.open?.(file);
  /*
   * No opener, so the specifier is placed and what is in that file is unknown.
   * Counted as placed: this reader's own `resolves` treats a resolved specifier
   * as an answer, and being stricter here than the word itself would measure
   * something `@calls` does not do.
   *
   * Placed, and `as` left unsaid: a file nobody opened cannot say what it
   * calls the thing (#329).
   */
  if (!opened) return { file };
  const bindings = bindingsIn(opened.source, opened.language);
  if (!bindings) return { file };
  const top = moduleScope(opened.source, opened.language);
  if (bindings.importedTwice.has(name) || top?.ambiguous(name)) return undefined;
  // Declared right here, at the file's top, under this name (#468: a method
  // of the same name inside a class is not something an import reaches). The
  // one branch that can say what the far end calls it, because it read the
  // declaration.
  if (declaredAtTop(top, name, bindings)) return { file, as: name };

  const onward = bindings.imported.get(name) ?? bindings.forwarded.get(name)
    ?? (top?.has(name, "value") === "other" ? bindings.shadowed.get(name) : undefined);
  if (!onward) {
    if (bindings.reExported.length > 0) {
      return throughWildcards(name, bindings, opened.imports, side, seen, depth);
    }
    /*
     * The permissive step, and it stays permissive about the *file* only. This
     * file neither declares the name nor forwards it and is still counted as
     * the resting place, which is right for a specifier somebody wrote down --
     * but nothing here read a declaration, so the name goes unsaid.
     */
    return bindings.wildcard ? undefined : { file };
  }

  const { files, library } = filesFor(onward.specifier, opened.imports);
  /*
   * Passed on from a library (#469): zx's `util.ts` re-exports what
   * `vendor-core.ts` takes from `zurk/spawn`. The name rests outside the
   * repository, exactly as if the call's own file had imported it there.
   */
  if (files.size === 0) return library && !onward.namespace ? { file: EXTERNAL_RECEIVER } : undefined;
  for (const next of files) {
    const rest = comesToRest(onward.name ?? name, next, side, seen, depth + 1);
    if (!rest) continue;
    /*
     * A hop that did not say what the far side calls it was followed under
     * the name this side uses, which is a guess about the spelling and not
     * about the file. The file stands; the name is dropped.
     */
    return onward.name ? rest : { file: rest.file };
  }
  return undefined;
}

/**
 * Whether a file's top declares `name` itself, in any namespace: a routine, a
 * value, a type. Where the parser lost part of the file, the file's whole list
 * of names stands in for its top, as it did before #468: a declaration the
 * parser turned into something else is still the file's.
 */
function declaredAtTop(top: ReturnType<typeof moduleScope>, name: string, bindings?: Bindings): boolean {
  if (top === undefined) return false;
  if ((["value", "type", "macro"] as const).some((space) => top.has(name, space) === "declared")) return true;
  return bindings !== undefined && top.broken && top.has(name, "value") === undefined && bindings.local.has(name);
}

/**
 * `comesToRest` with its one permissive step taken out.
 *
 * That step -- a file that does not declare the name and forwards nothing
 * still counting as the resting place -- is right for a specifier somebody
 * wrote down, and wrong for a wildcard's targets. A barrel re-exporting seven
 * modules would have every one of them answer with itself, so the uniqueness
 * rule below would see seven different answers and always refuse. Here a file
 * answers only if it actually declares the name or forwards it onward.
 */
function declaresOrForwards(
  name: string,
  file: string,
  side: CallSide,
  seen: Set<string>,
  depth: number,
): Rest | undefined {
  if (seen.has(file) || depth >= FOLLOW_LIMIT) return undefined;
  seen.add(file);
  const opened = side.open?.(file);
  if (!opened) return undefined;
  const bindings = bindingsIn(opened.source, opened.language);
  if (!bindings) return undefined;
  const top = moduleScope(opened.source, opened.language);
  if (bindings.importedTwice.has(name) || top?.ambiguous(name)) return undefined;
  if (declaredAtTop(top, name, bindings)) return { file, as: name };
  const onward = bindings.imported.get(name) ?? bindings.forwarded.get(name)
    ?? (top?.has(name, "value") === "other" ? bindings.shadowed.get(name) : undefined);
  if (onward) {
    const { files } = filesFor(onward.specifier, opened.imports);
    for (const next of files) {
      const rest = declaresOrForwards(onward.name ?? name, next, side, new Set(seen), depth + 1);
      if (!rest) continue;
      return onward.name ? rest : { file: rest.file };
    }
    return undefined;
  }
  if (bindings.reExported.length > 0) {
    return throughWildcards(name, bindings, opened.imports, side, seen, depth);
  }
  return undefined;
}

/**
 * Where a wildcard re-export puts a name, when exactly one of its targets has
 * it.
 *
 * The whole value of this is in the word *exactly*. A barrel's job is to
 * present several modules as one, and the name being asked after is declared
 * in one of them -- so the answer is there in the text, and refusing to look
 * was a doubt about something written down. What is not written down is which
 * one, so:
 *
 *   - every target must resolve to a file this reader can open. One that does
 *     not could be the one declaring the name, and the answer is a doubt.
 *   - the name must come to rest in one place. Two targets declaring it is a
 *     collision the text does not settle, and a doubt is the honest answer --
 *     the same rule `ambiguous` already applies one level up.
 *
 * Each target is followed with a fresh `seen`, because these are siblings
 * rather than a chain: one barrel re-exporting seven modules is one hop, and
 * sharing a visited set between them made the seventh look like a
 * seven-deep chain and run out of budget.
 */
function throughWildcards(
  name: string,
  bindings: Bindings,
  imports: CallSide["imports"],
  side: CallSide,
  seen: Set<string>,
  depth: number,
): Rest | undefined {
  let answer: Rest | undefined;
  for (const specifier of bindings.reExported) {
    const { files } = filesFor(specifier, imports);
    if (files.size === 0) return undefined;
    for (const next of files) {
      const rest = declaresOrForwards(name, next, side, new Set(seen), depth + 1);
      if (!rest) continue;
      if (answer !== undefined && answer.file !== rest.file) return undefined;
      answer = rest;
    }
  }
  return answer;
}

/** Where one call site's callee lives, when it can be placed at all. */
export type Placement = { file: string; concrete?: boolean; as?: string; overridden?: boolean;
  /** The class, `impl` type or trait the routine a compiler landed on is written in. */
  in?: string;
};

/**
 * A name's resting place: the file it settles in, and what that file calls it.
 *
 * `as` is present only where a declaration was actually read there (#329).
 * Every other way of arriving -- a file nobody could open, the permissive
 * step that counts a resolved specifier as placed without finding the
 * declaration, a hop whose grammar states no far-side name -- places the file
 * and says nothing about the spelling, because nothing read one.
 */
type Rest = { file: string; as?: string };

/**
 * `placeOf`'s local/imported/comesToRest lookup, factored out so a type name a
 * resolver hands back gets placed by the exact same rule a value name would be.
 *
 * Exported because `constructs.ts` asks the same question of a different thing
 * (#309): in Python `Response(body)` and `render(body)` are one syntax, and what
 * separates them is which file the name comes to rest in and what that file
 * declares it as. The same rule rather than a second copy of it -- a name placed
 * one way for `@calls` and another way for `@builds` is two readers that have to
 * agree and silently would not.
 */
export function placeName(name: string, side: CallSide, bindings: Bindings, site?: Node): Placement | { why: SiteUnresolved } {
  /*
   * Where the caller holds the call, the name is read where it is written
   * (#468): a parameter or a local of the same name is a value, and a class
   * declared inside another class is not in a module function's sight. A
   * built-in stays the doubt it always was here -- a type that is no file.
   */
  if (site) {
    const meaning = meaningOf(name, side, bindings, site, "value");
    if (meaning.at === "bound") return { why: "local-callee" };
    if (meaning.at === "unknown") return { why: meaning.why };
    if (meaning.at === "outside") return { why: "unbound" };
    if (meaning.at === "declared") return { file: side.file, as: name };
    if (meaning.at === "wildcard") return { file: meaning.file, as: name };
  }
  if (bindings.ambiguous.has(name)) return { why: "ambiguous" };
  const imported = bindings.imported.get(name);
  // Declared in this file, under the name written here: nothing renames a
  // name on its way into its own file.
  if (!imported) return bindings.local.has(name) ? { file: side.file, as: name } : { why: "unbound" };
  const { files, known } = filesFor(imported.specifier, side.imports);
  if (files.size === 0) return { why: known ? "unplaced" : "unbound" };
  // Followed under the name the *import* gives it, which is the far side's
  // spelling wherever the grammar wrote one down (#329).
  const settled = settlesOn(imported.name ?? name, files, side);
  return settled ? settled : { why: "elsewhere" };
}

/**
 * Which of a specifier's candidate files a name actually comes to rest in.
 *
 * One specifier can resolve to more than one file, and Rust is where it
 * happens: `crate::codec::encode` is recorded against both the file that
 * declares `mod codec` and `codec.rs` itself. `comesToRest` ends with a
 * permissive step -- a file that neither declares the name nor forwards it is
 * still counted as the resting place, which is right for a specifier somebody
 * wrote down and wrong as a tie-break. Taken in order, the first candidate
 * won on that fallback: `encode` was placed in `main.rs`, which declares no
 * `encode` at all, and the walk in `reach.ts` then stepped into a file with
 * nothing of that name in it and stopped.
 *
 * So the candidates are asked the strict question first -- does this file
 * declare the name, or forward it somewhere that does -- and only if none of
 * them does is the permissive answer taken, in the original order. A single
 * candidate is unaffected either way, which is every TypeScript and Python
 * import in the corpus.
 */
function settlesOn(name: string, files: Set<string>, side: CallSide): Rest | undefined {
  if (files.size > 1) {
    for (const file of files) {
      const declares = declaresOrForwards(name, file, side, new Set(), 0);
      if (declares) return declares;
    }
  }
  for (const file of files) {
    const rest = comesToRest(name, file, side, new Set());
    if (rest) return rest;
  }
  return undefined;
}

/**
 * The file a call is placed at when a resolver can say for certain the
 * receiver's type is declared outside this repository. Never a real path --
 * nothing on disk is named this -- and never read by `resolves`/`callsTo`,
 * so it can never be compared against a claim's own target file. Its only
 * job is to make a body's `blocking` filter (`callSitesIn`) see a placed
 * site rather than a `why`, which is the one thing "provably not a repo
 * routine" and "known to be this repo routine" have in common: neither one
 * leaves the call's destination in doubt.
 *
 * Exported so a safety measurement can tell this placement apart from a
 * real file without hardcoding the string a second time.
 */
export const EXTERNAL_RECEIVER = "<external-to-repository>";

/**
 * `receiver`'s narrower answer, when a caller supplied one. `side.resolveReceiver`
 * is asked for the receiver's type at its exact range: a named type is placed by
 * `placeName`, exactly as a bare name would be; a resolver that instead says the
 * type's own declaration lives outside the repository is placed immediately, with
 * no name match attempted. `undefined` -- no resolver, no range, or the resolver
 * had nothing to say -- leaves the caller to fall back to the plain `receiver`
 * refusal this reader always had.
 */
function placeThroughChecker(
  at: { start: number; end: number } | undefined,
  side: CallSide,
  bindings: Bindings,
): Placement | { why: SiteUnresolved } | undefined {
  if (!at || !side.resolveReceiver) return undefined;
  const resolved = side.resolveReceiver(at);
  if (!resolved) return undefined;
  if (resolved.kind === "external") return { file: EXTERNAL_RECEIVER };
  if (resolved.kind === "declared") return { file: resolved.file, concrete: resolved.concrete };
  return placeName(resolved.name, side, bindings);
}

/**
 * Where a checker's "go to definition" at the call's own name puts it (#351),
 * or `undefined` when that says nothing a verdict may rest on.
 *
 * Outside the repository settles the site. Inside it, the answer is a file
 * and a line, placed there with the checker's own word on whether the call
 * runs there (`concrete`) -- each language's rule, applied where the
 * definition is read (`referee-ts.ts`, `referee-python.ts`,
 * `referee-rust.ts`). Nobody saying counts as `false`, so the closed-body
 * check withholds rather than accuses on it.
 *
 * The name it rests under is the routine declared on that line, when one is;
 * the near-miss verdict names it (#329), and a line holding no routine names
 * nothing.
 *
 * And a method a subclass declares again is marked so (#353). A checker's
 * "runs there" is about the declaration it landed on -- a body, not an
 * interface's signature -- and says nothing about a class deriving from its
 * holder, which is what runs whenever the value is one.
 */
function placeThroughDefinition(
  memberAt: { start: number; end: number },
  side: CallSide,
): Placement | undefined {
  const found = side.declarationAt?.(memberAt);
  if (!found) return undefined;
  if (found === "outside") return { file: EXTERNAL_RECEIVER };
  const there = found.file === side.file ? side : side.open?.(found.file);
  const landed = there ? routineDeclaredOn(there.source, there.language, found.line) : undefined;
  return {
    file: found.file,
    concrete: found.concrete ?? false,
    ...(landed ? { as: landed.name } : {}),
    ...(landed?.holder && overriddenBelow(landed.holder, landed.name, side) ? { overridden: true } : {}),
    ...(landed?.holder && holderName(landed.holder) !== undefined ? { in: holderName(landed.holder)! } : {}),
  };
}

/** The name of what holds a routine -- a class's, or the type a Rust `impl` is for; a trait's own for a default method. */
function holderName(holder: Node): string | undefined {
  if (parametersOf(holder)) return undefined;
  if (holder.type === "impl_item") return implTypeName(holder);
  const name = holder.childForFieldName("name");
  return name && name.childCount === 0 ? name.text : undefined;
}

/**
 * Whether a class deriving from `holder` declares `member` again, by the
 * side's `overridden` (#353). Only a holder that is a class by structure --
 * named, and not itself a routine -- has anything deriving from it; a
 * function nested in another is not one.
 */
function overriddenBelow(holder: Node, member: string, side: CallSide): boolean {
  if (!side.overridden || parametersOf(holder)) return false;
  const name = holder.childForFieldName("name");
  if (!name || name.childCount !== 0) return false;
  return side.overridden(name.text, member);
}

/**
 * The routine with a body whose name is written on `line` (1-based), by the
 * same test `callSitesIn` finds bodies with -- a name, parameters, a body --
 * and the declaration holding it, if any (#351).
 *
 * The name's line, because that is the line every checker here reports a
 * definition at; the line a declaration *opens* on can be a decorator's.
 *
 * `holder` is the nearest enclosing node that is itself a declaration -- one
 * with a `name` or a `type` field, the class, `impl` or trait around a method
 * -- and `undefined` for a routine at the top of its file. What a holder
 * means for where a call runs is each language's own rule, which is why this
 * returns the node rather than a verdict.
 */
export function routineDeclaredOn(
  source: string,
  language: Language,
  line: number,
): { name: string; node: Node; holder?: Node } | undefined {
  const tree = parseSource(source, language);
  if (!tree) return undefined;
  const found = routinesByLine(tree, source).get(line);
  return found ? { ...found } : undefined;
}

type RoutineOnLine = { name: string; node: Node; holder?: Node };

/**
 * Every routine in a tree, by the line its name is on: for each line the
 * first one a walk from the top meets, with the declaration it sits in --
 * exactly what `routineDeclaredOn` used to find by walking the file from the
 * top once per question. A Rust check asks it of the same file for every
 * place a definition lands, and on redb that walk was 41% of everything the
 * checker did (CPU profile, 2026-11-26). Kept per tree, like the macro index.
 */
const routinesByTree = new WeakMap<Tree, Map<number, RoutineOnLine>>();

function routinesByLine(tree: Tree, source: string): Map<number, RoutineOnLine> {
  const known = routinesByTree.get(tree);
  if (known) return known;
  const found = new Map<number, RoutineOnLine>();
  const isDeclaration = (node: Node) => Boolean(node.childForFieldName("name") ?? node.childForFieldName("type"));
  const visit = (node: Node, holder: Node | undefined): void => {
    const name = node.childForFieldName("name") ?? node.childForFieldName("left");
    const value = node.childForFieldName("value");
    if (
      name && name.childCount === 0
      && (parametersOf(node) ?? parametersOf(value))
      && (node.childForFieldName("body") ?? value?.childForFieldName("body"))
    ) {
      // The first met on a line wins, as the walk that stopped there did: a parent before its children.
      const line = lineOf(source, name.startIndex);
      if (!found.has(line)) found.set(line, { name: name.text, node, ...(holder ? { holder } : {}) });
    }
    const inside = isDeclaration(node) ? node : holder;
    for (let index = 0; index < node.childCount; index += 1) {
      const child = node.child(index);
      if (child) visit(child, inside);
    }
  };
  visit(tree.rootNode, undefined);
  routinesByTree.set(tree, found);
  return found;
}

/**
 * Where `self.foo()` / `this.foo()` runs (#353).
 *
 * A member of `self` is a member of whatever the routine belongs to, and
 * that used to be the whole rule: this file, under the name written on it.
 * It is right only when the class declares `foo` itself and nothing deriving
 * from it declares `foo` again, and each half had a correct arrow going red:
 *
 *   `foo` declared by a subclass too   a base class calling its own hook
 *                                      runs the subclass's -- marked
 *                                      `overridden`, which withholds
 *   `foo` not declared here at all     inherited from a base, or a value
 *                                      set on the instance: it runs in
 *                                      some other file. Put to "go to
 *                                      definition" where the caller offers
 *                                      it, as a `through` call is, and a
 *                                      `receiver` doubt where it does not
 *
 * Rust keeps the old rule inside an `impl`, which nothing can override. A
 * trait's default method is the one place Rust has the hazard: `self.foo()`
 * there runs whatever each implementation says `foo` is.
 *
 * With no holder -- a routine at the top of its file, a method of an object
 * literal -- there is no class to judge by, and the old rule stands.
 */
function placeOwn(
  callee: Extract<Callee, { kind: "own" }>,
  side: CallSide,
  holder: Node | undefined,
  at?: Node,
): Placement | { why: SiteUnresolved } {
  const here: Placement = { file: side.file, as: callee.name };
  const ask = (): Placement | { why: SiteUnresolved } =>
    (side.declarationAt ? placeThroughDefinition(callee.nameAt, side) : undefined) ?? { why: "receiver" };
  if (side.language === "rust") {
    if (!holder) return ask();
    /*
     * An `impl` is for one type, and `self.len()` is that type's `len` -- only
     * when an `impl` of the same type in this file declares one (#468). The
     * rule before was "this file", and an `impl Shape for Vec<u8>` calling
     * `self.len()` was read as some other type's `len` written beside it: 551
     * calls the compiler places in the standard library or a crate. Anything
     * else -- `Vec`'s own, a `Deref` target's, a trait's in scope -- is the
     * compiler's to say.
     */
    if (!holder.childForFieldName("type")) return { ...here, overridden: true };
    return implDeclares(holder, callee.name, side) ? here : ask();
  }
  /*
   * `this` is fixed by the nearest function that is not an arrow (#468). A
   * class's method has the class's; an object literal's method has whatever
   * calls it, which for Vite's plugin hooks is Rollup's context and not the
   * module -- 83 `this.error()`/`this.resolve()` calls were placed at
   * same-named functions of the file. So a literal's `this.x()` is the
   * literal's own `x` when it declares one, and a plain function's is unknown.
   */
  if (at && side.language !== "python") {
    const owner = thisOwner(at, side);
    if (owner?.kind === "literal") return objectDeclares(owner.node, callee.name) ? here : ask();
    if (owner?.kind !== "class") return ask();
  }
  if (!holder) return ask();
  if (!declaresMember(holder, callee.name)) {
    if (inheritedHere(holder, callee.name, side) === "yes") return overriddenBelow(holder, callee.name, side) ? { ...here, overridden: true } : here;
    return ask();
  }
  return overriddenBelow(holder, callee.name, side) ? { ...here, overridden: true } : here;
}

/** What fixes `this` at a call: a class's method, an object literal's method, or a plain function. */
function thisOwner(at: Node, side: CallSide): { kind: "class" | "literal" | "function"; node: Node } | undefined {
  for (const up of enclosing(side.source, side.language, at)) {
    if (up.type === "arrow_function") continue;
    if (up.type === "method_definition") {
      const container = enclosing(side.source, side.language, up)[0];
      return container?.type === "object" ? { kind: "literal", node: container } : { kind: "class", node: up };
    }
    if (up.type === "function_expression" || up.type === "function" || up.type === "generator_function") {
      const pair = enclosing(side.source, side.language, up)[0];
      const literal = pair?.type === "pair" ? enclosing(side.source, side.language, pair)[0] : undefined;
      return literal?.type === "object" ? { kind: "literal", node: literal } : { kind: "function", node: up };
    }
    if (up.type === "function_declaration" || up.type === "generator_function_declaration") return { kind: "function", node: up };
    if (up.type === "class_static_block" || up.type === "public_field_definition" || up.type === "field_definition") {
      return { kind: "class", node: up };
    }
  }
  return undefined;
}

/** Whether an object literal declares `member`: `{ step() {} }`, `{ step: () => .. }`. */
function objectDeclares(literal: Node, member: string): boolean {
  for (let index = 0; index < literal.childCount; index += 1) {
    const one = literal.child(index);
    const key = one?.childForFieldName("name") ?? one?.childForFieldName("key");
    if (key && key.text.replace(/^["']|["']$/g, "") === member) return true;
    if (one?.type === "shorthand_property_identifier" && one.text === member) return true;
  }
  return false;
}

/** The type an `impl` is for, without its generics or references: `Wrap` in `impl<T> Trait for &Wrap<T>`. */
function implTypeName(impl: Node): string | undefined {
  let type = impl.childForFieldName("type");
  for (let step = 0; type && step < 4; step += 1) {
    if (type.type === "type_identifier" || type.type === "primitive_type") return type.text;
    if (type.type === "scoped_type_identifier") return type.childForFieldName("name")?.text;
    type = type.childForFieldName("type") ?? null;
  }
  return undefined;
}

/**
 * Whether an `impl` of the same type as `holder`, anywhere in this file,
 * declares `method` -- or `holder` implements a trait this file declares
 * whose default body is `method`. Either is where `self.method()` runs; a
 * type's inherent method wins over a trait's, and both are written here.
 */
function implDeclares(holder: Node, method: string, side: CallSide): boolean {
  const type = implTypeName(holder);
  const tree = (holder as Node & { tree?: Tree }).tree ?? parseSource(side.source, side.language);
  if (!type || !tree) return false;
  const trait = holder.childForFieldName("trait");
  const traitName = trait ? (trait.childForFieldName("name") ?? trait.childForFieldName("type") ?? trait).text : undefined;
  const methods = rustMethods(tree);
  return Boolean(methods.anyImpl.get(type)?.has(method) || traitName !== undefined && methods.traits.get(traitName)?.has(method));
}

/**
 * The methods each type's `impl`s and each trait in one Rust file declare,
 * read once per tree: `self.x()` and `Type::x()` ask it per call, and a walk
 * of the whole file per call was most of what #468 added to a census.
 */
const rustMethods_ = new WeakMap<Tree, { inherent: Map<string, Set<string>>; anyImpl: Map<string, Set<string>>; traits: Map<string, Set<string>> }>();

function rustMethods(tree: Tree): { inherent: Map<string, Set<string>>; anyImpl: Map<string, Set<string>>; traits: Map<string, Set<string>> } {
  const known = rustMethods_.get(tree);
  if (known) return known;
  const made = { inherent: new Map<string, Set<string>>(), anyImpl: new Map<string, Set<string>>(), traits: new Map<string, Set<string>>() };
  const add = (into: Map<string, Set<string>>, key: string, node: Node) => {
    const body = node.childForFieldName("body");
    const set = into.get(key) ?? new Set<string>();
    into.set(key, set);
    for (let index = 0; body && index < body.childCount; index += 1) {
      const item = body.child(index);
      const name = item?.type === "function_item" ? item.childForFieldName("name")?.text : undefined;
      if (name) set.add(name);
    }
  };
  each(tree.rootNode, (node) => {
    if (node.type === "impl_item") {
      const type = implTypeName(node);
      if (!type) return;
      add(made.anyImpl, type, node);
      if (!node.childForFieldName("trait")) add(made.inherent, type, node);
    } else if (node.type === "trait_item") {
      const name = node.childForFieldName("name")?.text;
      if (name) add(made.traits, name, node);
    }
  });
  rustMethods_.set(tree, made);
  return made;
}

/**
 * Whether `member` comes to `holder` from a base class declared in this same
 * file, which is then where it runs (#468). Followed through bases written
 * here only: a base imported from elsewhere, or one that cannot be read, ends
 * the search, because a base it could not see may be the one declaring it.
 */
function inheritedHere(holder: Node, member: string, side: CallSide, depth = 0): "yes" | "no" | "unknown" {
  if (depth >= FOLLOW_LIMIT) return "unknown";
  const name = holder.childForFieldName("name");
  if (!name || name.childCount !== 0) return "unknown";
  const tree = (holder as Node & { tree?: Tree }).tree ?? parseSource(side.source, side.language);
  if (!tree) return "unknown";
  const known = inherited_.get(tree) ?? new Map<string, "yes" | "no" | "unknown">();
  inherited_.set(tree, known);
  const key = `${name.text}\0${member}\0${depth}`;
  const remembered = known.get(key);
  if (remembered) return remembered;
  const answer = ((): "yes" | "no" | "unknown" => {
    const read = declaredBases(side.source, name.text, side.language);
    if (!("bases" in read) || read.doubt) return "unknown";
    const classes = classesIn(tree);
    for (const base of read.bases) {
      // `object` declares nothing a call names; any other base written
      // nowhere here is somebody else's, and may be the one declaring it.
      if (base.name === "object" && side.language === "python") continue;
      const named = classes.get(base.name) ?? [];
      if (named.length !== 1) return "unknown";
      if (declaresMember(named[0]!, member)) return "yes";
      const above = inheritedHere(named[0]!, member, side, depth + 1);
      if (above !== "no") return above;
    }
    return "no";
  })();
  known.set(key, answer);
  return answer;
}

const inherited_ = new WeakMap<Tree, Map<string, "yes" | "no" | "unknown">>();
const classes_ = new WeakMap<Tree, Map<string, Node[]>>();

/** The classes one file declares, by name, read once per tree. */
function classesIn(tree: Tree): Map<string, Node[]> {
  const known = classes_.get(tree);
  if (known) return known;
  const made = new Map<string, Node[]>();
  each(tree.rootNode, (node) => {
    const name = /class_(declaration|definition)$|^class$/.test(node.type) ? node.childForFieldName("name")?.text : undefined;
    if (name !== undefined) made.set(name, [...made.get(name) ?? [], node]);
  });
  classes_.set(tree, made);
  return made;
}

/**
 * Whether a call through a name imported from a library is the library's own
 * code (#469). A bare call is -- the name is one the library exports. So is a
 * member of a module: a namespace import (`import * as path`, Python's
 * `import asyncio`), or in Rust a lower-case path (`use std::mem`, then
 * `mem::swap`). A member of anything else the library hands out is a value's
 * method: Flask's `current_app` is this repository's app, and a Rust type
 * (`HashMap::from`) runs whichever `From` impl the crate wrote.
 */
function libraryOwn(callee: Callee, imported: Binding, bound: string, side: CallSide): boolean {
  if (callee.kind === "bare") return true;
  if (callee.kind !== "through") return false;
  if (side.language === "rust") return /^[a-z_][a-z0-9_]*$/.test(bound);
  return imported.namespace;
}

/**
 * Whether an expression receiver is a path into a library's modules (#469):
 * `os.path.join()` under `import os`, `std::mem::swap()` written in place.
 * Only a chain of plain names, starting at a module import from a library
 * (Rust: every segment lower-case, and the path is one `deps-rust.ts` read
 * as a library's).
 */
function libraryReceiver(
  callee: Extract<Callee, { kind: "through" }>,
  side: CallSide,
  bindings: Bindings,
  site: Node | undefined,
): boolean {
  const written = side.source.slice(callee.at.start, callee.at.end).replace(/\s+/g, "");
  const rust = side.language === "rust";
  const parts = written.split(rust ? "::" : ".");
  if (parts.length < 2 || !parts.every((one) => (rust ? /^[a-z_][a-z0-9_]*$/ : /^[A-Za-z_$][\w$]*$/).test(one))) return false;
  const root = parts[0]!;
  const meaning = meaningOf(root, side, bindings, site, "value");
  if (meaning.at === "imported") {
    const imported = bindings.imported.get(root);
    if (!imported || (!rust && !imported.namespace) || (site ? bindings.importedTwice : bindings.ambiguous).has(root)) return false;
    return filesFor(imported.specifier, side.imports).library;
  }
  if (!rust || (meaning.at !== "unknown" && meaning.at !== "outside")) return false;
  return filesFor(written, side.imports).library;
}

/**
 * Where one call site's callee lives, or why the reader cannot say.
 *
 * The target-free twin of `resolves`, and every branch below is the same branch
 * in the same order -- the reasons have to match, or a body counted closed here
 * would be a body `@calls` still refuses on. One branch has no twin: a name
 * declared as a value rather than a routine (#402) is never spelt as the
 * head, so `resolves` is never asked about one. `resolves`/`callsTo` never calls
 * `placeThroughChecker`: a resolver only narrows what this function reports,
 * never what the live `@calls` word does.
 */
function placeOf(
  callee: Callee,
  side: CallSide,
  bindings: Bindings,
  /**
   * The call itself, where the name is looked up from (#468): what a name
   * means depends on the scopes around the spot it is written. Absent where
   * nobody holds a node, and the file's top is asked instead.
   */
  site?: Node,
  /**
   * The class, `impl` or trait the enclosing routine is a member of --
   * `holdersIn` -- for an `own` call to be judged against (#353). Absent
   * where there is no routine to ask, as `site` is.
   */
  holder?: Node,
): Placement | { why: SiteUnresolved } {
  if (callee.kind === "computed") return { why: "computed" };
  if (callee.kind === "through" && callee.runs) return { why: callee.runs };
  if (reachesAnything(callee, side, bindings, site)) return { why: "dynamic" };

  if (callee.kind === "own") return placeOwn(callee, side, holder, site);

  const bound = callee.kind === "through" ? callee.through : callee.name;
  const at = callee.kind === "through" ? callee.at : undefined;
  /*
   * A resolver is only ever a fallback for a `through` callee -- `bare` and
   * `own` calls have no receiver expression for one to be asked about.
   *
   * The resolver answers about the **receiver**, so the file it hands back is
   * where the receiver's type lives and the name reached there is the member
   * as written: `x.paint()` is a call to `paint`, whatever `x` turned out to
   * be. A placement's own `as` here would be the type's name, which is a
   * different question, so it is replaced rather than passed on (#329).
   */
  const throughChecker = (): { why: SiteUnresolved } | Placement => {
    /*
     * "Go to definition" instead of the receiver's type where the caller
     * offers it (#351), and no second question when it has no answer. The
     * receiver's answer is the one that placed `strat.search()` on an
     * `Arc<dyn Strategy>` outside the repository, because `Arc` is; asked as
     * a fallback on the bench it placed nothing the definition had not, and
     * doubled what the first pass asks a language server.
     */
    if (side.declarationAt && callee.kind === "through") {
      return placeThroughDefinition(callee.memberAt, side) ?? { why: "receiver" };
    }
    const placed = placeThroughChecker(at, side, bindings);
    if (!placed) return { why: "receiver" };
    return "file" in placed ? { ...placed, as: callee.name } : placed;
  };

  // An expression receiver -- `make().run()`, `a.b.c()` -- names nothing to
  // look up. Dynamic dispatch, and the reader cannot say whose method it is --
  // unless a resolver can, from the expression itself rather than its name,
  // or it is a library's module path, `os.path` or `std::mem` (#469).
  if (!bound) {
    if (callee.kind === "through" && libraryReceiver(callee, side, bindings, site)) return { file: EXTERNAL_RECEIVER };
    return throughChecker();
  }

  if (callee.kind === "through") {
    const member = memberOfType(callee, side, site, holder);
    if (member) return member;
  }
  const meaning = meaningOf(bound, side, bindings, site, callee.kind === "bare" && site?.type === "macro_invocation" ? "macro" : "value");
  /*
   * A macro written in another file of the crate, in textual scope from a
   * parent module (#471): `tri!` used in `de.rs`, written in `lib.rs` above
   * `mod de;`; `debug!` from `#[macro_use] mod macros;`. Placed at the file
   * that writes it, as one written in this file is.
   */
  if (meaning.at === "unknown" && meaning.why === "unbound" && callee.kind === "bare" && site?.type === "macro_invocation" && side.language === "rust") {
    const files = new Set(crateMacros(bound, side.file, side.open)?.map((one) => one.file));
    if (files.size === 1) return { file: [...files][0]!, as: callee.name };
  }
  switch (meaning.at) {
    case "unknown":
      // Ambiguous as a *value* name (declared twice over) does not mean the
      // resolver is confused -- it asked the compiler at one exact position,
      // which binding governs there is not in doubt for it the way it is for
      // a linear text read.
      return callee.kind === "through" ? throughChecker() : { why: meaning.why };
    case "bound":
      /*
       * A parameter or a local holds a *value*, and `unbound` would send a
       * reader looking for an import that is not missing (#337).
       */
      return callee.kind === "through" ? throughChecker() : { why: "local-callee" };
    case "outside":
      /*
       * A name the language or the host put here (#337, #468): `isinstance`,
       * `Number`, `Ok`, `setTimeout`. Nothing imported it because nothing has
       * to, and there is no file in any repository it can reach. Placed
       * outside the repository, which lets a body close and can never be
       * what an arrow reaches. A member of one -- `Math.max`, `str.join` --
       * is outside too, where the language closes the type to additions.
       */
      if (callee.kind !== "through") return { file: EXTERNAL_RECEIVER };
      return closedToAdditions(bound, callee.name, side) ? { file: EXTERNAL_RECEIVER } : throughChecker();
    case "declared":
      /*
       * Declared here. A bare name means this file's own; a member reached
       * *through* a local value is that value's method, and its type is not in
       * the text even though the name it is bound to is -- unless a resolver
       * says what it is.
       */
      if (callee.kind === "through") return throughChecker();
      if (!runsWhenCalled(side.source, callee.name, side.language)) return { why: "local-callee" };
      return { file: side.file, as: callee.name };
    case "wildcard":
      // Brought in by a wildcard from the one file that declares it.
      if (callee.kind === "through") return throughChecker();
      {
        const far = meaning.file === side.file ? side : side.open?.(meaning.file);
        if (far && !runsWhenCalled(far.source, callee.name, far.language)) return { why: "local-callee" };
      }
      return { file: meaning.file, as: callee.name };
    case "imported":
  }

  const imported = bindings.imported.get(bound);
  // Read at the spot, only two imports of the name are a collision left to see.
  const collides = site ? bindings.importedTwice : bindings.ambiguous;
  if (!imported || collides.has(bound)) {
    return callee.kind === "through" ? throughChecker() : { why: collides.has(bound) ? "ambiguous" : "unbound" };
  }
  /*
   * `x.foo()` where `x` happens to be imported: only a question about
   * `imported.specifier`'s own file when `x` is a *namespace* import
   * (`import * as x`) -- `foo` genuinely is a member of that module then.
   * An ordinary named import (`import { x }`) used as a receiver is a
   * method call on a value, never a namespace access, whatever file `x`
   * itself came from happens to declare under the name `foo`. Treating the
   * two the same is how this measurement's own safety check (#226) caught
   * `PUNCTUATION.has(...)` -- `PUNCTUATION`, a `Set` imported by name --
   * "placed" at the file `PUNCTUATION` comes from: `comesToRest` found no
   * `has` declared there, found no wildcard either, and its own permissive
   * "probably declared there anyway" fallback answered instead of refusing.
   * That fallback is right for a genuine namespace; it was never asked
   * whether this was one.
   */
  const { files, known, library } = filesFor(imported.specifier, side.imports);
  /*
   * A library's own code (#469): a name it exports, called bare -- `cast()`,
   * `isNil()`, `max()` -- or a member of it as a module -- `asyncio.Task()`,
   * `path.join()`, `mem::swap()`. Nothing of this repository's runs there
   * unless the call hands it something that does, and the route check
   * follows that as a step (`handedOn`).
   */
  if (files.size === 0 && library && libraryOwn(callee, imported, bound, side)) return { file: EXTERNAL_RECEIVER };
  if (callee.kind === "through" && !imported.namespace) return throughChecker();

  if (files.size === 0) {
    // `bound` reads as a namespace/module import whose specifier did not
    // resolve -- correct for `ns.foo()`, and not the last word for a
    // `through` callee: `bound` naming an import is not proof the receiver
    // is a namespace rather than an ordinary value that merely shares its
    // name with one, and a resolver answers the value question directly.
    if (callee.kind === "through") return throughChecker();
    return { why: known ? "unplaced" : "unbound" };
  }
  /*
   * Followed under the far side's own spelling for a bare call -- `import
   * { render as r }` and `r()` is a call to `render` over there (#329). A
   * member reached through a namespace keeps its own name: the alias in
   * `import * as ns` renames the module, never what is inside it.
   */
  const under = callee.kind === "through" ? callee.name : imported.name ?? callee.name;
  const settled = settlesOn(under, files, side);
  /*
   * The far file declares a value there rather than something that runs:
   * `export const Memoed = memo(Widget)`, or `export default memo(Widget)`
   * under a default import, which names the far side nothing (#402). Only a
   * name the walk read a declaration for is asked -- `as` is set exactly then.
   */
  if (settled && callee.kind !== "through") {
    const far = side.open?.(settled.file);
    const runs = !far ? true
      : settled.as !== undefined ? runsWhenCalled(far.source, settled.as, far.language)
      : imported.name === undefined ? defaultExportRuns(far.source, far.language)
      : true;
    if (!runs) return { why: "local-callee" };
  }
  if (settled) return settled;
  return callee.kind === "through" ? throughChecker() : { why: "elsewhere" };
}

/**
 * What a name means at a call, by `names.ts` (#468) -- or, with no call to
 * stand at, by what the file's top binds, which is what every reader asked
 * before there was a lookup.
 */
function meaningOf(name: string, side: CallSide, bindings: Bindings, site: Node | undefined, space: "value" | "macro"): Meaning {
  if (site) {
    return lookUp(name, site, {
      source: side.source, language: side.language, wildcard: (specifier, wanted, space) => wildcardBrings(specifier, wanted, space, side),
    }, space);
  }
  if (bindings.ambiguous.has(name)) return { at: "unknown", why: "ambiguous" };
  if (bindings.imported.has(name)) return { at: "imported" };
  if (bindings.local.has(name)) return { at: "declared" };
  if (!bindings.wildcard && providedByLanguage(name, side.language)) return { at: "outside" };
  return { at: "unknown", why: "unbound" };
}

/**
 * What a wildcard brings in, for one name (#468). Into the repository it is
 * opened and read, under the same budget as any re-export; into a Rust crate
 * outside it, it can bring nothing of the repository's.
 */
function wildcardBrings(specifier: string, name: string, space: Space, side: CallSide): WildcardAnswer {
  const { files, known } = filesFor(specifier, side.imports);
  if (files.size === 0) {
    if (side.language !== "rust" || !known) return "unknown";
    const first = specifier.replace(/^::/, "").split("::")[0] ?? "";
    if (/^(crate|self|super|Self)$/.test(first)) return "unknown";
    // A module of this file's own, written `use parser::*` (2018 paths).
    if (new RegExp(`\\bmod\\s+${escapeName(first)}${NAME_END}`, "u").test(side.source)) return "unknown";
    return "outside";
  }
  let answer: WildcardAnswer = "lacks";
  for (const file of files) {
    const one = exportsName(name, space, file, side, new Set(), 0);
    if (one === "unknown") return one;
    if (typeof one === "object") {
      if (typeof answer === "object" && answer.has !== one.has) return "unknown";
      answer = one;
    } else if (one === "outside" && answer === "lacks") answer = "outside";
  }
  return answer;
}

/** Whether a file the repository holds puts `name` in reach of a wildcard over it. */
function exportsName(name: string, space: Space, file: string, side: CallSide, seen: Set<string>, depth: number): WildcardAnswer {
  if (seen.has(file) || depth >= FOLLOW_LIMIT) return "unknown";
  seen.add(file);
  const opened = side.open?.(file);
  if (!opened) return "unknown";
  const top = moduleScope(opened.source, opened.language);
  if (!top) return "unknown";
  /*
   * A Python `__all__` is the whole of what a star import over the module
   * brings (#460): a name it does not list is not carried, whatever the
   * module declares. One this cannot read leaves every name unknown.
   */
  if (top.limited) {
    if (!top.listed) return "unknown";
    if (!top.listed.includes(name)) return "lacks";
  }
  const has = top.has(name, space);
  if (has) return { has: has === "declared" ? file : undefined };
  if (top.unread(name)) return "unknown";
  let answer: WildcardAnswer = "lacks";
  for (const specifier of top.wildcards) {
    const { files, known } = filesFor(specifier, opened.imports);
    if (files.size === 0) {
      const first = specifier.split("::")[0] ?? "";
      if (opened.language === "rust" && known && !/^(crate|self|super|Self)$/.test(first)) { answer = "outside"; continue; }
      return "unknown";
    }
    for (const next of files) {
      const one = exportsName(name, space, next, side, seen, depth + 1);
      if (one === "unknown" || typeof one === "object") return one;
      if (one === "outside") answer = "outside";
    }
  }
  return answer;
}

/**
 * `Type::method()` and `Self::method()`, read as the type's own where the
 * text says which (#468): an `impl` of that type in this file declares the
 * method. Undefined leaves the call to the rest of `placeOf`.
 */
function memberOfType(
  callee: Extract<Callee, { kind: "through" }>,
  side: CallSide,
  site: Node | undefined,
  holder: Node | undefined,
): Placement | undefined {
  if (side.language !== "rust" || !site) return undefined;
  let type: string | undefined;
  if (callee.through === "Self") type = holder?.type === "impl_item" ? implTypeName(holder) : undefined;
  else if (/^[A-Z]\w*$/.test(callee.through)) {
    // The type this spot sees by that name is one this file declares.
    const meaning = lookUp(callee.through, site, {
      source: side.source, language: side.language, wildcard: (specifier, wanted, space) => wildcardBrings(specifier, wanted, space, side),
    }, "type");
    if (meaning.at === "declared") type = callee.through;
  }
  if (!type) return undefined;
  const tree = (site as Node & { tree?: Tree }).tree ?? parseSource(side.source, side.language);
  if (!tree) return undefined;
  /*
   * An inherent `impl` only. A type's own method wins over any trait's, so a
   * trait `impl` here declaring `state_len` says nothing about
   * `OwnedDFA::state_len(self)` when `OwnedDFA` has its own in another file
   * -- regex's remapper is exactly that, and placing it here was wrong.
   */
  return rustMethods(tree).inherent.get(type)?.has(callee.name) ? { file: side.file, as: callee.name } : undefined;
}

const RUST_CLOSED_TYPES = new Set(["Box", "String", "Vec", "Option", "Result"]);
const PRELUDE_TRAIT_METHODS = new Set([
  "from", "into", "try_from", "try_into", "default", "clone", "clone_from", "eq", "ne", "cmp", "partial_cmp",
  "lt", "le", "gt", "ge", "max", "min", "clamp", "hash", "fmt", "to_string", "to_owned", "next", "next_back",
  "extend", "from_iter", "into_iter", "as_ref", "as_mut", "drop", "borrow", "borrow_mut", "deref", "deref_mut",
  "call", "call_mut", "call_once", "from_str",
]);

/**
 * Whether no code in the repository can add `member` to the built-in `type`
 * (#468). ECMAScript's namespaces and Python's built-in types are closed to
 * additions from outside; Rust's are not -- any trait in scope can lend
 * `Vec` a method -- so there it holds only when neither this file nor any
 * file of the repository it imports from declares a function of that name.
 * A host object -- `window`, `globalThis` -- is a bag anybody may write to.
 */
function closedToAdditions(type: string, member: string, side: CallSide): boolean {
  if (side.language === "python") return true;
  if (side.language !== "rust") return type !== "globalThis" && providedByLanguage(type, side.language);
  /*
   * A prelude trait's method is implemented wherever the crate likes:
   * `Vec::from(mine)` runs an `impl From<Mine> for Vec<u8>` written in any
   * file, and `Default::default()` runs whichever type's is wanted. Only a
   * type's own methods, on the types that have nothing but.
   */
  if (!RUST_CLOSED_TYPES.has(type) || PRELUDE_TRAIT_METHODS.has(member)) return false;
  const reach = functionsInReach(side);
  return reach !== undefined && !reach.has(member);
}

const reach_ = new Map<string, Set<string> | undefined>();

/**
 * Every function name this file and the repository files it imports from
 * declare -- the methods a trait in scope could lend a standard type --
 * read once per file rather than once per `Vec::new()`. `undefined` when one
 * of those files could not be opened, which leaves every such call open.
 */
function functionsInReach(side: CallSide): Set<string> | undefined {
  const key = `${side.file}\n${side.source}`;
  if (reach_.has(key)) return reach_.get(key);
  let names: Set<string> | undefined = new Set<string>();
  const take = (source: string) => { for (const m of source.matchAll(/\bfn\s+([A-Za-z_]\w*)/g)) names?.add(m[1]!); };
  take(side.source);
  for (const one of side.imports) {
    if (!one.file) continue;
    const opened = side.open?.(one.file);
    if (!opened) { names = undefined; break; }
    take(opened.source);
  }
  reach_.set(key, names);
  if (reach_.size > 64) reach_.delete(reach_.keys().next().value!);
  return names;
}

/** One call site as `callSitesIn` lists it, placed or refused. */
/**
 * Where the value a call runs is written (`CallSitePlaced.calleeAt`): the
 * called name, a member's name, or a computed callee's whole expression --
 * `new`'s too. None for a render, and none for JavaScript's `x.call(..)`
 * that `valueCalled` could not read as a call of `x`.
 */
function valueCalledAt(callee: Callee, at: Node): { start: number; end: number } | undefined {
  if (at.type !== "call_expression" && at.type !== "call" && at.type !== "new_expression") return undefined;
  if (callee.kind === "computed") {
    const written = at.childForFieldName("function") ?? at.childForFieldName("constructor");
    return written ? { start: written.startIndex, end: written.endIndex } : undefined;
  }
  if (callee.kind === "through") return callee.runs ? undefined : callee.memberAt;
  return callee.nameAt;
}

function siteOf(callee: Callee, side: { source: string; language: Language }, at: Node, where: Placement | { why: SiteUnresolved }): CallSitePlaced {
  const passes = passesOf(at, side);
  const calleeAt = valueCalledAt(callee, at);
  return {
    name: callee.kind === "computed" ? "" : callee.name,
    line: lineOf(side.source, at.startIndex),
    receiver: callee.kind === "through",
    ...(calleeAt ? { calleeAt } : {}),
    ...(passes ? { passes } : {}),
    ...(callee.kind === "through" ? { memberAt: callee.memberAt } : {}),
    ...(callee.kind === "computed" ? {} : { nameAt: callee.kind === "through" ? callee.memberAt : callee.nameAt }),
    ...("file" in where
      ? {
          file: where.file,
          ...(where.concrete !== undefined ? { concrete: where.concrete } : {}),
          ...(where.as !== undefined ? { declaredAs: where.as } : {}),
          ...(where.overridden ? { overridden: true } : {}),
          ...(where.in !== undefined ? { declaredIn: where.in } : {}),
        }
      : { why: where.why }),
  };
}

/**
 * Every call site in every routine of one file, each placed or refused.
 *
 * **A measurement, not a word (#217).** `callsBetween` asks whether one body
 * calls one named far end, and reports its doubts per *ask*. This asks the
 * question the other way round -- what does this body call, all of it -- because
 * that is the question a closed region needs. A body with no unplaced call site
 * has an enumerable call set, and only then does "this routine does not call
 * that one" become refutable from an absence rather than silence.
 *
 * Nothing consumes this but `scripts/measure-closed-bodies.mts`. It puts no
 * colour on a diagram and no word rests on it.
 */
export function callSitesIn(
  side: CallSide,
  /** One routine's name, or a test by name and opening line: a class tail's routines, found by position (#459). */
  only?: string | ((routine: string, line: number) => boolean),
): CallSitesReading {
  const bindings = bindingsIn(side.source, side.language);
  if (!bindings) return { read: false, why: "unreadable" };
  const tree = parseSource(side.source, side.language);
  if (!tree) return { read: false, why: "unreadable" };

  const bodies: BodyCallSites[] = [];
  /** Which class each routine is a member of (#353), read on the first body that is placed. */
  let holders: Map<number, Node> | undefined;
  const tests = rustTestNamesakes(tree, side.language);
  each(tree.rootNode, (node) => {
    if (tests?.has(node.id)) return;
    // A key in an object literal is a routine here exactly where `routinesNamed` finds it (#477).
    const name = node.type === "impl_item"
      ? node.childForFieldName("type")
      : node.childForFieldName("key")
        ? declarationName(node) ?? null
        : node.childForFieldName("name") ?? node.childForFieldName("left");
    if (!name || name.childCount !== 0) return;
    const value = node.childForFieldName("value");
    /*
     * `parameters` is the test `routinesNamed` uses, and using the same one is
     * the point: the population here has to be the population `@calls` would be
     * asked about. An `impl` block passes `holdsRoutines` there and is not a
     * body, so it is left out -- its methods are found on their own.
     */
    if (!(parametersOf(node) ?? parametersOf(value))) return;
    /*
     * And it must actually have a body. A method *signature* -- in a TS
     * interface, a Rust trait, an overload declaration -- has parameters and no
     * body, and counting one is not a small error: it reads as a routine that
     * makes no calls, so it lands in the trivially-closed column and inflates
     * the very number this is here to measure. `board-server.ts` alone declared
     * `setFile` and `close` twice that way. The referee found it.
     */
    if (!(node.childForFieldName("body") ?? value?.childForFieldName("body"))) return;

    const opened = lineOf(side.source, node.startIndex);
    const body: BodyCallSites = {
      routine: name.text,
      line: opened,
      lines: node.text.split("\n").length,
      sites: [],
    };
    /*
     * `only` names the one routine whose sites are wanted, and the rest are
     * listed without being placed (#reach).
     *
     * Placing a site is where a receiver reaches a real checker, and a
     * language server answers one question at a time over a pipe. The
     * cross-file walk reads whole *files* and needs one *body* out of each,
     * so placing all of them made two arrows over a handful of Flask modules
     * 212 questions and twenty-eight seconds -- for perhaps thirty that were
     * on the route. The walk asks for what it is about to read and lists the
     * rest, which is all it needs them for: mapping a definition's line to
     * the routine holding it, and finding whether a file declares a name.
     *
     * A body listed this way has an empty `sites`, which reads as a routine
     * that calls nothing -- and that would be a closed body to anything
     * counting them. So `only` is never passed by a caller that draws a
     * conclusion from the absence of sites, and `reach.ts` keys its cache by
     * routine as well as file so one body's reading is never handed back for
     * another's.
     */
    if (only !== undefined && !(typeof only === "string" ? name.text === only : only(name.text, opened))) { bodies.push(body); return; }
    holders ??= holdersIn(tree.rootNode);
    const holder = holders.get(node.id);
    const quiet = side.language === "python" ? quietReads(node, bindings, side) : undefined;
    const nested = new Set<number>();
    const visit = (inner: Node): void => {
      /*
       * A macro's arguments are loose tokens rather than a tree. Where they
       * are read as code (#471) their calls are sites like any other. What is
       * left -- tokens that are not code, a macro whose expansion may run more
       * than is written -- is a doubt about the whole body here, unlike
       * `callsTo`, which only raises it when the name asked after is in the
       * tokens. A body cannot be closed around calls nobody can see.
       */
      if (inner.type === "token_tree") {
        if (nested.has(inner.id)) return;
        each(inner, (one) => { if (one !== inner && one.type === "token_tree") nested.add(one.id); });
        const macro = readMacro(inner, side, bindings);
        if (!macro.open) body.readMacros = true;
        if (macro.open) {
          const invocation = enclosing(side.source, side.language, inner)[0];
          body.sites.push({
            name: "",
            line: lineOf(side.source, inner.startIndex),
            why: "macro",
            receiver: false,
            ...(invocation?.type === "macro_invocation"
              ? { macro: { at: { start: invocation.startIndex, end: invocation.endIndex }, read: macro.tops !== undefined } }
              : {}),
          });
        }
        const before = body.sites.length;
        for (const top of macro.tops ?? []) each(top, visit);
        for (let at = before; at < body.sites.length; at += 1) body.sites[at] = { ...body.sites[at]!, inMacro: true };
        return;
      }
      const written = calleeOf(inner) ?? constructedBy(inner) ?? renderedBy(inner);
      if (!written) return;
      const callee = valueCalled(written, side, bindings, inner, holder);
      const where = placeOf(callee, side, bindings, inner, holder);
      if ("why" in where && where.why === "dynamic" && quiet?.has(inner.id)) {
        body.sites.push({ ...siteOf(callee, side, inner, { file: EXTERNAL_RECEIVER }), byName: true });
        return;
      }
      /*
       * A local holding one of several functions, every one written down
       * (#417): one site for each it can hold, and none for a function
       * written out in the routine, whose calls are already listed.
       */
      const chosen = "why" in where && where.why === "local-callee" && callee.kind === "bare"
        ? chosenCallees(node, callee.name, inner, side.language)
        : undefined;
      if (chosen) {
        for (const choice of chosen) {
          const held: Callee = choice.callee ?? { kind: "bare", name: choice.name, nameAt: choice.at };
          body.sites.push(siteOf(held, side, inner, placeOf(held, side, bindings, inner, holder)));
        }
        return;
      }
      /*
       * A call on a value nothing could type, handed a function of this
       * repository's -- `xs.map(helper)`, `pool.submit(self.run)`: whatever
       * method it turns out to be may run what it is handed, so the name it
       * calls does not settle what it reaches (`runsItsOwnName`).
       */
      const handed = "why" in where && where.why === "receiver" ? inner.childForFieldName("arguments") : null;
      const handsOn = handed !== null && handsAFunction(handed, side, bindings, holder, node);
      body.sites.push({ ...siteOf(callee, side, inner, where), ...(handsOn ? { handsOn: true as const } : {}) });
    };
    each(node, visit);
    bodies.push(body);
  });
  return { read: true, bodies };
}

/* ------------------------------------------------------ Rust macros (#471) */

/** A `macro_rules!` the repository writes, and the file it is written in. */
interface MacroDefinition { file: string; node: Node }

/**
 * Where a macro comes from, as far as its arguments go: std's, whose
 * arguments are code that runs and whose expansion calls nothing of the
 * repository's; one the repository defines with `macro_rules!`; or one nobody
 * here can read -- a library's, which may be a procedural macro free to do
 * anything with its tokens.
 */
type MacroOrigin =
  | { kind: "std"; name: string }
  | { kind: "repo"; name: string; definitions: MacroDefinition[] }
  | { kind: "unknown" };

/**
 * std's macros whose arguments are not code that runs here (`stringify!`), or
 * that paste in code nobody wrote at the call (`include!`, `concat_idents!`).
 */
const UNREAD_STD_MACROS = new Set([
  "stringify", "include", "concat_idents", "trace_macros", "log_syntax", "cfg_accessible", "cfg_eval",
  "define_opaque", "derive_const", "type_ascribe",
]);

/** A call a macro's expansion makes that runs only std: `Ok(v)`, `Box::new(x)`. */
const STD_CALLS = new Set([
  "Ok", "Err", "Some", "None", "drop", "Box::new", "String::new", "String::from", "Vec::new", "Vec::with_capacity",
  "Default::default", "From::from", "Into::into",
]);

const STANDARD_CRATE = /^(?:std|core|alloc)$/;

/** Attributes whose tokens are a condition or a lint name, and that run nothing. */
const INERT_ATTRIBUTES = new Set(["cfg", "allow", "warn", "deny", "forbid", "expect", "doc"]);

/**
 * What a macro's argument tokens are, read (#471): the code written in them
 * when the macro is one whose arguments are code -- std's, or a
 * `macro_rules!` the repository writes -- and whether the expansion may still
 * run something not written there (`open`, the doubt every macro was before).
 *
 * A library's macro is not read: it may be procedural, and a procedural macro
 * can drop, rename or paste its tokens. Nor are tokens that are not a list of
 * expressions (`$x`, `=>`, a pattern, a DSL), nor any `token_tree` that is not
 * a macro's argument (an attribute's, a `macro_rules!` body).
 */
function readMacro(tokens: Node, side: CallSide, bindings: Bindings): { tops?: Node[]; open: boolean } {
  if (side.language !== "rust") return { open: true };
  const invocation = enclosing(side.source, side.language, tokens)[0];
  /*
   * `#[cfg(not(feature = "x"))]` on a statement is not a macro: its tokens
   * are a condition, and the statement under it is read like any other, in
   * both settings. Nor do `allow`, `doc` and the other lint and doc
   * attributes run anything. Any other attribute may be a procedural one.
   */
  if (invocation?.type === "attribute") return { open: !INERT_ATTRIBUTES.has(invocation.child(0)?.text ?? "") };
  if (invocation?.type !== "macro_invocation") return { open: true };
  const origin = macroOrigin(invocation, side, bindings);
  if (origin.kind === "unknown") return { open: true };
  if (origin.kind === "repo" && !origin.definitions.every(takesExpressions)) return { open: true };
  const form = origin.kind === "std" && origin.name === "matches" ? "match" : "list";
  const tops = macroArguments(invocation, tokens, side.source, form);
  if (!tops) return { open: true };
  const open = origin.kind === "repo" ? expansionOpen(origin.definitions, side, 0, new Set()) : false;
  return { tops, open };
}

/** Which macro an invocation runs, as far as `readMacro` needs to know. */
function macroOrigin(invocation: Node, side: CallSide, bindings: Bindings): MacroOrigin {
  const written = invocation.childForFieldName("macro");
  if (!written) return { kind: "unknown" };
  const steps = written.text.split("::").map((step) => step.trim());
  const name = steps[steps.length - 1]!;
  if (steps.length > 1) {
    // `std::println!`, `core::ptr::addr_of!`. A path into a crate -- this one's
    // `#[macro_export]` or a library's -- is not followed here.
    const first = steps[0] === "" ? steps[1] : steps[0];
    return first !== undefined && STANDARD_CRATE.test(first) && !UNREAD_STD_MACROS.has(name) ? { kind: "std", name } : { kind: "unknown" };
  }
  if (UNREAD_STD_MACROS.has(name)) return { kind: "unknown" };
  const meaning = meaningOf(name, side, bindings, invocation, "macro");
  switch (meaning.at) {
    case "declared": {
      const definitions = macroRulesIn(side.file, side.source, name);
      return definitions.length > 0 ? { kind: "repo", name, definitions } : { kind: "unknown" };
    }
    case "outside": {
      // A crate may write a macro of std's name in a parent module, which this file's own scopes cannot see.
      const definitions = crateMacros(name, side.file, side.open);
      if (definitions) return { kind: "repo", name, definitions };
      return providedByLanguage(name, "rust") ? { kind: "std", name } : { kind: "unknown" };
    }
    case "imported": {
      const specifier = bindings.imported.get(name)?.specifier ?? "";
      const first = specifier.replace(/^::/, "").split("::")[0] ?? "";
      if (STANDARD_CRATE.test(first)) return { kind: "std", name };
      const definitions = [...filesFor(specifier, side.imports).files]
        .flatMap((file) => {
          const far = file === side.file ? side : side.open?.(file);
          return far && far.language === "rust" ? macroRulesIn(file, far.source, name) : [];
        });
      return definitions.length > 0 ? { kind: "repo", name, definitions } : { kind: "unknown" };
    }
    case "unknown": {
      if (meaning.why !== "unbound") return { kind: "unknown" };
      const definitions = crateMacros(name, side.file, side.open);
      if (definitions) return { kind: "repo", name, definitions };
      return providedByLanguage(name, "rust") ? { kind: "std", name } : { kind: "unknown" };
    }
    default:
      return { kind: "unknown" };
  }
}

/**
 * Whether every rule of a `macro_rules!` takes its arguments as expressions
 * or passes tokens on whole (`$e:expr`, `$($arg:tt)*`, separated by `,` or
 * `;`). A rule that takes them apart -- `$self:ident . $method:ident (..)`,
 * a `$t:ty`, a keyword it matches on -- can run the call it was handed on
 * something else entirely: rayon's `convert_char!(self.drive(c))` calls
 * `drive` on an iterator it builds, not on `self`.
 */
function takesExpressions(definition: MacroDefinition): boolean {
  let rules = 0;
  for (let at = 0; at < definition.node.childCount; at += 1) {
    const rule = definition.node.child(at);
    if (rule?.type !== "macro_rule") continue;
    rules += 1;
    const left = rule.childForFieldName("left");
    if (!left || !matcherOfExpressions(left, true)) return false;
  }
  return rules > 0;
}

function matcherOfExpressions(pattern: Node, outer: boolean): boolean {
  for (let at = 0; at < pattern.childCount; at += 1) {
    const token = pattern.child(at)!;
    const edge = outer && (at === 0 || at === pattern.childCount - 1);
    if (edge && /^[([{\])}]$/.test(token.type)) continue;
    switch (token.type) {
      case "token_binding_pattern": {
        const kind = token.childForFieldName("type")?.text;
        if (kind !== "expr" && kind !== "tt") return false;
        break;
      }
      case "token_repetition_pattern":
        if (!matcherOfExpressions(token, false)) return false;
        break;
      case "$": case "(": case ")": case "*": case "+": case "?": case ",": case ";":
        break;
      default:
        if (/comment/.test(token.type)) break;
        return false;
    }
  }
  return true;
}

/**
 * Every `macro_rules!` in a parsed tree, by name, in the order the file
 * writes them: one walk of a file per tree, not one per macro looked up.
 *
 * `macroRulesIn` used to walk the whole file for every macro call it was
 * asked about, and a crate full of macros asks thousands of times: on
 * regex it was 39% of everything the checker did (CPU profile, 2026-11-25),
 * and the bench's slowest project. Keyed on the tree itself: the parse cache
 * hands back the same tree for the same text, a file whose text changed is a
 * new tree with an index of its own, and a tree the cache lets go of takes
 * its entry with it.
 */
const macrosByTree = new WeakMap<Tree, Map<string, Node[]>>();

/** Every `macro_rules! name` written in one file. */
function macroRulesIn(file: string, source: string, name: string): MacroDefinition[] {
  const tree = parseSource(source, "rust");
  if (!tree) return [];
  let byName = macrosByTree.get(tree);
  if (!byName) {
    const found = new Map<string, Node[]>();
    each(tree.rootNode, (node) => {
      if (node.type !== "macro_definition") return;
      const named = node.childForFieldName("name")?.text;
      if (named === undefined) return;
      const list = found.get(named);
      if (list) list.push(node);
      else found.set(named, [node]);
    });
    macrosByTree.set(tree, found);
    byName = found;
  }
  return (byName.get(name) ?? []).map((node) => ({ file, node }));
}

/**
 * Whether expanding these definitions may run something their arguments do
 * not show: a call nobody can place from a template -- a method, a path into
 * this crate (`$crate::x()`), a function whose name is passed in (`$f()`), a
 * library's call -- or a macro of the repository's that may itself. A call
 * into std (`core::result::Result::Err(e)`, `Ok(v)`) and std's macros are
 * not; neither is a library's macro, whose expansion can only reach its own
 * crate and what it is handed.
 */
function expansionOpen(definitions: MacroDefinition[], side: CallSide, depth: number, seen: Set<string>): boolean {
  if (depth > 4) return true;
  for (const definition of definitions) {
    const key = `${definition.file}:${definition.node.startIndex}`;
    if (seen.has(key)) continue;
    seen.add(key);
    for (let at = 0; at < definition.node.childCount; at += 1) {
      const rule = definition.node.child(at);
      if (rule?.type !== "macro_rule") continue;
      const right = rule.childForFieldName("right");
      if (right && templateOpen(right, definition, side, depth, seen)) return true;
    }
  }
  return false;
}

function templateOpen(tokens: Node, definition: MacroDefinition, side: CallSide, depth: number, seen: Set<string>): boolean {
  for (let at = 0; at < tokens.childCount; at += 1) {
    const token = tokens.child(at)!;
    // A repetition, `$( .. )*`, holds tokens like any bracket: a call written inside one is a call.
    if (token.type === "token_tree" || token.type === "token_repetition") {
      // `#[cfg(feature = "x")]` written in the template is an attribute, not a call of `cfg`.
      const attribute = tokens.child(at - 1)?.type === "#" || (tokens.child(at - 1)?.type === "!" && tokens.child(at - 2)?.type === "#");
      if (attribute) continue;
      // `(..)(..)`, `xs[i](..)`, `$($arg)*(..)`: a call of whatever the brackets, or the arguments, hold.
      const before = tokens.child(at - 1)?.type;
      if (token.type === "token_tree" && token.text.startsWith("(") && (before === "token_tree" || before === "token_repetition")) return true;
      if (templateOpen(token, definition, side, depth, seen)) return true;
      continue;
    }
    if (token.type !== "identifier" && token.type !== "metavariable") continue;
    const next = tokens.child(at + 1);
    const call = next?.type === "token_tree" && next.text.startsWith("(");
    const macro = next?.type === "!" && tokens.child(at + 2)?.type === "token_tree";
    if (!call && !macro) continue;
    // The path written before the name: `a::b::name(..)`, `::core::x(..)`.
    const steps = [token.text];
    let before = at - 1;
    while (before >= 1 && tokens.child(before)?.type === "::" && /^(identifier|metavariable)$/.test(tokens.child(before - 1)?.type ?? "")) {
      steps.unshift(tokens.child(before - 1)!.text);
      before -= 2;
    }
    const leading = before >= 0 && tokens.child(before)?.type === "::";
    if (!leading && before >= 0 && tokens.child(before)?.type === ".") return true;
    const first = steps[0]!;
    if (STANDARD_CRATE.test(first)) continue;
    if (first.startsWith("$")) return true;
    if (macro) {
      if (steps.length > 1 || leading) {
        if (/^(crate|self|super)$/.test(first)) return true;
        continue;
      }
      const inner = macroRulesIn(definition.file, sourceOf(definition, side) ?? "", token.text);
      const found = inner.length > 0 ? inner : crateMacros(token.text, definition.file, side.open);
      if (found) {
        if (expansionOpen(found, side, depth + 1, seen)) return true;
        continue;
      }
      if (providedByLanguage(token.text, "rust") && !UNREAD_STD_MACROS.has(token.text)) continue;
      return true;
    }
    if (!leading && STD_CALLS.has(steps.join("::"))) continue;
    return true;
  }
  return false;
}

function sourceOf(definition: MacroDefinition, side: CallSide): string | undefined {
  return definition.file === side.file ? side.source : side.open?.(definition.file)?.source;
}

const crateMacroCache = new WeakMap<object, Map<string, MacroDefinition[] | null>>();

/**
 * The `macro_rules! name` in textual scope at `file` from the modules around
 * it (#471): one written in a parent module above the `mod` that leads here,
 * or in a `#[macro_use] mod` declared above it -- the usual
 * `#[macro_use] mod macros;` at the top of a crate's `lib.rs`. Read up the
 * module tree by the 2018 file layout (`a/b.rs` or `a/b/mod.rs` is declared
 * by `a.rs`, `a/mod.rs`, `lib.rs` or `main.rs`); a module declared any other
 * way (`#[path]`) ends the climb, and the name stays unknown.
 *
 * The nearest level that defines the name wins, all its definitions together:
 * a crate writes one per `#[cfg]` (`debug!` with and without a feature), and
 * either may be the one compiled.
 */
function crateMacros(name: string, file: string, open: CallSide["open"]): MacroDefinition[] | undefined {
  if (!open) return undefined;
  const cache = crateMacroCache.get(open) ?? crateMacroCache.set(open, new Map()).get(open)!;
  const key = `${file}\0${name}`;
  const known = cache.get(key);
  if (known !== undefined) return known ?? undefined;
  let found: MacroDefinition[] | undefined;
  let child = file;
  for (let depth = 0; depth < 16 && !found; depth += 1) {
    const parent = parentModule(child, open);
    if (!parent) break;
    const here = macrosAbove(parent.file, parent.root, parent.declared, name, open, 0);
    if (here.length > 0) found = here;
    child = parent.file;
  }
  cache.set(key, found ?? null);
  return found;
}

/** The files a module directory's own module may be written in. */
function ownersOf(dir: string): string[] {
  if (dir === "." || dir === "") return ["lib.rs", "main.rs", "mod.rs"];
  return [`${dir}/lib.rs`, `${dir}/main.rs`, `${dir}/mod.rs`, `${dir}.rs`];
}

/** The directory a file's `mod x;` declarations are looked for in. */
function childDirectory(file: string): string {
  const dir = path.posix.dirname(file);
  const base = path.posix.basename(file, ".rs");
  if (base === "lib" || base === "main" || base === "mod") return dir;
  return dir === "." ? base : `${dir}/${base}`;
}

/** The module that declares `file` with `mod name;`, and that declaration. */
function parentModule(file: string, open: NonNullable<CallSide["open"]>): { file: string; root: Node; declared: number } | undefined {
  if (!file.endsWith(".rs")) return undefined;
  const dir = path.posix.dirname(file);
  const base = path.posix.basename(file, ".rs");
  if (base === "lib" || base === "main") return undefined;
  const [owner, child] = base === "mod" ? [path.posix.dirname(dir), path.posix.basename(dir)] : [dir, base];
  if (base === "mod" && (dir === "." || dir === "")) return undefined;
  for (const candidate of ownersOf(owner)) {
    if (candidate === file) continue;
    const read = open(candidate);
    if (!read || read.language !== "rust") continue;
    const root = parseSource(read.source, "rust")?.rootNode;
    if (!root) continue;
    for (let at = 0; at < root.childCount; at += 1) {
      const item = root.child(at)!;
      if (item.type === "mod_item" && !item.childForFieldName("body") && item.childForFieldName("name")?.text === child) {
        return { file: candidate, root, declared: item.startIndex };
      }
    }
  }
  return undefined;
}

/** The `macro_rules! name` a module's top writes above `before`, itself or through a `#[macro_use] mod`. */
function macrosAbove(file: string, root: Node, before: number, name: string, open: NonNullable<CallSide["open"]>, depth: number): MacroDefinition[] {
  const out: MacroDefinition[] = [];
  for (let at = 0; at < root.childCount; at += 1) {
    const item = root.child(at)!;
    if (item.startIndex >= before) break;
    if (item.type === "macro_definition" && item.childForFieldName("name")?.text === name) out.push({ file, node: item });
    if (item.type !== "mod_item" || depth > 2 || !macroUse(root, at)) continue;
    const body = item.childForFieldName("body");
    if (body) {
      out.push(...macrosAbove(file, body, Infinity, name, open, depth + 1));
      continue;
    }
    const module = item.childForFieldName("name")?.text;
    if (!module) continue;
    const dir = childDirectory(file);
    for (const candidate of [`${dir}/${module}.rs`, `${dir}/${module}/mod.rs`].map((one) => one.replace(/^\.\//, ""))) {
      const read = open(candidate);
      const inner = read?.language === "rust" ? parseSource(read.source, "rust")?.rootNode : undefined;
      if (!inner) continue;
      out.push(...macrosAbove(candidate, inner, Infinity, name, open, depth + 1));
      break;
    }
  }
  return out;
}

/** Whether the item at `at` carries `#[macro_use]`, among the attributes written right above it. */
function macroUse(parent: Node, at: number): boolean {
  for (let above = at - 1; above >= 0; above -= 1) {
    const one = parent.child(above);
    if (!one) break;
    if (/comment/.test(one.type)) continue;
    if (one.type !== "attribute_item") break;
    if (/^#\[\s*macro_use\b/.test(one.text)) return true;
  }
  return false;
}
