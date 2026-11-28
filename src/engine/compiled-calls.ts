/**
 * What rustc says a Rust function calls (#357).
 *
 * ## The bad outcome
 *
 * Half the wrong `@calls` arrows planted on Rust boards went unanswered, and
 * the wall was one thing: a call written inside a macro. clap writes
 * `ok!(self.parse(..))` all over its parser, so `get_matches_with` reads as a
 * routine that makes two calls when it makes fourteen. The text reader sees a
 * token tree and has to stop -- it cannot close a body around calls nobody can
 * see. rust-analyzer's call hierarchy has the same hole and hides it: it leaves
 * every call inside a macro off the list without saying so (#355), which is
 * how #355's "trust the language server" arm called a correct clap arrow wrong.
 *
 * rustc does not have the hole. `--emit=mir` prints every body after macro
 * expansion, with every call it makes as a terminator, and a call it cannot
 * pin down -- through a function pointer, through a closure somebody passed
 * in -- is printed as exactly that rather than left out. #355 put it to the
 * planted bench: Rust went from 26 to 52 of 73 planted mistakes caught with
 * no correct arrow called wrong, and on its own it found the call on all 20
 * correct Rust arrows it could read.
 *
 * ## What this file is, and is not
 *
 * The pure half: read a dump, find the body a board's routine is, and say
 * whether that body could reach the head. Building the dump is
 * `referee-rustc.ts`'s; deciding what an arrow is told is `calls.ts`'s.
 *
 * Everything here errs one way. A body that cannot be matched to exactly one
 * declaration with the same number of parameters is no answer, and so is one
 * whose declaration build settings can switch parts of. The caller then falls
 * back to the text reading, which is what it did before this existed.
 *
 * ## The four ways a "never" from this list would be wrong
 *
 * Every one of them is a call that happens and is not written as a call to
 * the head's name. The review on #357 named them, and each is a guard below:
 *
 *   a call through a trait       `<T as Transport>::handle` runs whichever
 *                                `handle` `T` has, and that one may call the
 *                                head; on a type parameter, `Self`, `dyn` or
 *                                `impl Trait` nothing is refuted at all
 *   a function passed as a value `map(double)` calls nothing named `double`
 *                                here; the name is in the body, which is
 *                                enough to stay quiet
 *   a call the language makes    `a + b`, `?`, `format!("{}", x)` and a
 *                                value going out of scope run a trait's
 *                                method without the method's name anywhere;
 *                                a head in `impl Trait for X` whose `X` the
 *                                body mentions is left alone
 *   code the build left out      `#[cfg(..)]` on a routine declared twice,
 *                                `cfg!()`, `cfg_attr`, or a `#[cfg]` region
 *                                that names the head or holds a macro --
 *                                rustc compiled one setting, and a call in
 *                                another is not in the list (#366)
 */
import path from "node:path";

import { parametersOf, parseSource, type Node } from "./parse";

/** One call rustc lists in a body. */
export type CompiledCall =
  /**
   * A call to a function rustc named. `name` is the last segment: `handle` for
   * `<T as Transport>::handle`. `through` is the type on the left of `as`,
   * when the call was written through a trait -- `T` there, `Http` in
   * `<Http as Transport>::handle`.
   */
  | {
    kind: "named"; name: string; through?: string;
    /**
     * Where the function lives, for a call not written through a trait:
     * `de::Deserializer::<R>::eat_char` -> `de`, `Deserializer`, `eat_char`.
     * An `<impl Error>` segment is read as `Error`, and generic arguments
     * are dropped. Absent where nothing can be said, which no reader here
     * takes as "inside the crate" (#434).
     */
    path?: string[];
  }
  /** A call whose target is a value: a function pointer, a closure passed in, `dyn Fn`. */
  | { kind: "opaque"; wrote: string };

/** One function's body, with its closures and its `async` body folded in. */
export interface CompiledBody {
  /** The path rustc printed, without parameters: `<impl at src/a.rs:4:1: 4:9>::run`, `parse`. */
  path: string;
  /** How many parameters the header declares, `self` included. */
  params: number;
  calls: CompiledCall[];
  /**
   * How many values the body drops. A drop runs the value's `Drop`, if its
   * type has one, and MIR writes it as `drop(_n)` rather than as a call.
   */
  drops: number;
  /**
   * Every identifier the body mentions, locals' names from `debug` lines
   * included. Two readers use it and both err the safe way with more words:
   * a head the body so much as names is not refuted, and a call the text
   * shows is looked for here before the list is trusted at all.
   */
  words: Set<string>;
  /**
   * `words`, less the names locals are given (`debug vtable => _5;`): what the
   * body's statements and declarations mention (#434). anyhow's
   * `construct_from_context` holds a local `vtable` beside the crate's `fn
   * vtable`, and the local's name alone made "never" impossible. A function
   * held in a local still shows here: its type, `fn() {double}`, is written on
   * the local's declaration and on every call that hands it on.
   */
  mentions?: Set<string>;
  /**
   * Every call the body makes is to a function declared in this crate, and
   * it drops nothing (#434). Then no library code runs on its behalf, and a
   * library trait's method -- `Display::fmt`, serde's `deserialize_enum` --
   * cannot run without its name in the list. Set once the whole crate is
   * read; absent is "not known", which is never taken as yes.
   */
  onlyHere?: boolean;
  /**
   * Every type the body creates a value of, by its last path segment (#362):
   * the head of every aggregate rustc writes -- `Widget { .. }`, `Tagged(..)`,
   * `Shape::Circle { .. }` gives both `Shape` and `Circle` -- and the type of
   * every value a call hands back, read off the local the call writes into.
   * `Widget::default()`, `x.clone()` and `x.into()` into a `Widget` all land
   * here, which is the point: the text cannot say what `x.clone()` makes, and
   * this can. A reference is looked through (`&mut Widget` counts), which is
   * the quiet side for an accusation resting on this set being without B.
   */
  made: Set<string>;
  /**
   * The aggregates alone: every type the body builds a value of in place,
   * `Widget { .. }`, `Tagged(..)`, `Kind::Variant(..)` (#396). `made` also
   * holds what a call hands back, which is right for refuting and wrong for
   * confirming -- `B::new()` is B's own routine making one, not this body.
   * A constant read, `= const StateID::ZERO;`, builds nothing and is left out.
   */
  built: Set<string>;
  /**
   * The types of the values the body's calls hand back, by last segment
   * (batch 8): `made` less the aggregates. An enum variant at the head may be
   * in a value of its enum a call hands back.
   */
  handedBack?: Set<string>;
  /**
   * Every identifier written on a line rustc writes as a call: the callee's
   * path, its type arguments, `<T as Trait>` (batch 7). Everything a body
   * runs of a type's own code is on such a line -- `Widget::run(..)`,
   * `<Widget as ToString>::to_string(..)`, `<Pair as PartialEq>::eq(..)` --
   * or is a `drop` of a value whose type writes `Drop`. A type named only
   * off them (a local's type, what the routine returns) runs nothing here.
   */
  callWords: Set<string>;
  /**
   * Whether every basic block of the body (and of each closure folded into
   * it) ends in a terminator this reader recognises. rustc says its printed
   * format may change; if it ever prints a call in a shape `TERMINATOR` does
   * not match, the call would vanish from `calls` and `callWords`, and a body
   * that makes calls would read as one that makes none. A block ending in
   * anything unrecognised makes this false, and the list is then not read at
   * all (`compiledBodiesFor`): every reader falls back to the text. Across
   * the 253 dumps of the corpus on rustc 1.99 every block ends in a
   * recognised line (`terminate(abi);` closes some cleanup blocks).
   */
  listWhole: boolean;
}

/** One crate's bodies, indexed the two ways a declaration can be found. */
export interface CompiledCrate {
  /** Repo-relative files rustc read to build the crate: every module, and nothing else. */
  files: ReadonlySet<string>;
  /** The crate's root file, repo-relative: `src/lib.rs`. */
  root: string;
  /** Methods, by the `impl` holding them: `src/a.rs:12` -> the bodies declared inside it. */
  byImpl: Map<string, CompiledBody[]>;
  /** Everything else, by its last segment. */
  byName: Map<string, CompiledBody[]>;
}

/** Where a dump's relative paths start from, and where the board's start from. */
export interface CompiledPlaces {
  /** Absolute: the directory cargo ran rustc in, which is the workspace root. */
  workspace: string;
  /** Absolute: the repository the board lives in. */
  repo: string;
  /** Absolute: the crate's root file. */
  root: string;
}

/**
 * A dump and its dep-info, read into a crate.
 *
 * `depInfo` is the Makefile rule rustc writes with `--emit=dep-info`: the
 * first rule's prerequisites are every source file the crate was built from.
 * That is what tells a file rustc compiled from one it never saw -- a binary
 * target's `main.rs`, a module switched off by a feature -- and the second kind
 * must be no answer, never a routine that calls nothing.
 */
export function readCompiledCrate(
  mir: string,
  depInfo: string,
  places: CompiledPlaces,
  /** A repo-relative file's text, for the `impl` headers `markOnlyHere` reads; without it no bare `Type::m` is this crate's. */
  read?: (file: string) => string | undefined,
): CompiledCrate {
  const toRepo = (written: string): string | undefined => {
    const relative = path.relative(places.repo, path.resolve(places.workspace, written));
    if (relative.startsWith("..") || path.isAbsolute(relative)) return undefined;
    return relative.split(path.sep).join("/");
  };

  const files = new Set<string>();
  const rule = depInfo.split("\n").find((line) => line.includes(": "));
  if (rule) {
    const prerequisites = rule.slice(rule.indexOf(": ") + 2);
    for (const written of prerequisites.split(/(?<!\\) /)) {
      const file = written.replace(/\\ /g, " ").trim();
      if (!file.endsWith(".rs")) continue;
      const inRepo = toRepo(file);
      if (inRepo) files.add(inRepo);
    }
  }

  const bodies = bodiesIn(mir);
  const byImpl = new Map<string, CompiledBody[]>();
  const byName = new Map<string, CompiledBody[]>();
  const add = (into: Map<string, CompiledBody[]>, key: string, body: CompiledBody) => {
    into.set(key, [...(into.get(key) ?? []), body]);
  };
  for (const body of bodies) {
    const segments = segmentsOf(body.path);
    const at = segments.findIndex((segment) => segment.startsWith("<impl at "));
    if (at >= 0) {
      /*
       * `<impl at FILE:LINE:COL: LINE:COL>::method`. Anything longer after the
       * impl is a function declared inside a method's body, which a board's
       * routine is never matched to -- see `compiledBodiesOf`.
       */
      if (segments.length !== at + 2) continue;
      const span = segments[at]!.match(/^<impl at (.+):(\d+):\d+: \d+:\d+>$/);
      const file = span ? toRepo(span[1]!) : undefined;
      if (file) add(byImpl, `${file}:${span![2]}`, body);
      continue;
    }
    add(byName, segments[segments.length - 1]!, body);
  }
  const root = toRepo(places.root) ?? places.root;
  markOnlyHere(bodies, inherentOwners(byImpl, read));
  return { files, root, byImpl, byName };
}

/**
 * Sets `onlyHere` on every body (#434): no drop, and every call matched to a
 * function this dump holds a body for.
 *
 * rustc writes an item of this crate without the crate's name and anybody
 * else's with it -- `core::result::Result` -- except that a name unique
 * among every crate it read is written bare, whoever declared it:
 * `Option::<T>::unwrap`, `hold(..)`, `Counter::bump(..)`. So a call is this
 * crate's when it is
 *
 *   under a module          `de::Deserializer::<R>::eat_char` against a body
 *                           `de::<impl at src/de.rs:..>::eat_char`
 *   a bare name             `hold(..)`, and the crate has a body printed
 *                           `hold` -- unique, so it is that one
 *   a bare type's method    `Counter::bump(..)`, and the crate has an inherent
 *                           `impl Counter` holding `bump` -- unique, and only
 *                           the crate declaring a type can write one
 *
 * Nothing else: a call through a trait may run a library's blanket
 * implementation. Either way the body stays "not known", the quiet side.
 */
function markOnlyHere(bodies: readonly CompiledBody[], owners: ReadonlyMap<string, Set<string>>): void {
  const modulesOf = new Map<string, Set<string>>();
  for (const body of bodies) {
    const segments = segmentsOf(body.path);
    const at = segments.findIndex((segment) => segment.startsWith("<impl at "));
    if (at >= 0 && segments.length !== at + 2) continue;
    const modules = at >= 0 ? segments.slice(0, at) : segments.slice(0, -1);
    // A bare free function is keyed under no module; a bare impl's methods come from `owners`.
    if (modules.length === 0 && at >= 0) continue;
    const name = segments[segments.length - 1]!;
    modulesOf.set(name, (modulesOf.get(name) ?? new Set()).add(modules.join("::")));
  }
  const here = (call: CompiledCall): boolean => {
    if (call.kind !== "named" || call.through !== undefined || !call.path) return false;
    const path = call.path;
    if (path.length === 1) return modulesOf.get(call.name)?.has("") ?? false;
    if (path.length === 2 && owners.get(path[0]!)?.has(call.name)) return true;
    const known = modulesOf.get(call.name);
    if (!known) return false;
    // A free function under its modules, or a method under its modules and its type.
    return [1, 2].some((after) => {
      const modules = path.slice(0, path.length - after);
      return modules.length > 0 && known.has(modules.join("::"));
    });
  };
  for (const body of bodies) body.onlyHere = body.drops === 0 && body.calls.every(here);
}

/**
 * The type each inherent `impl` of the crate is for, with the methods the
 * dump holds for it: `Counter` -> `bump`, `push`. Read off the source at the
 * span rustc gives the impl, `impl Counter` at `src/helpers.rs:30:1: 30:13`.
 * A trait's `impl .. for ..` is left out.
 */
function inherentOwners(
  byImpl: ReadonlyMap<string, CompiledBody[]>,
  read: ((file: string) => string | undefined) | undefined,
): Map<string, Set<string>> {
  const owners = new Map<string, Set<string>>();
  if (!read) return owners;
  const texts = new Map<string, string[] | undefined>();
  for (const [key, bodies] of byImpl) {
    const span = bodies[0] && segmentsOf(bodies[0].path).find((segment) => segment.startsWith("<impl at "))
      ?.match(/^<impl at .+:(\d+):(\d+): (\d+):(\d+)>$/);
    if (!span) continue;
    const file = key.slice(0, key.lastIndexOf(":"));
    if (!texts.has(file)) texts.set(file, read(file)?.split("\n"));
    const lines = texts.get(file);
    const [startLine, startCol, endLine, endCol] = span.slice(1).map(Number) as [number, number, number, number];
    if (!lines || startLine !== endLine) continue;
    const header = lines[startLine - 1]?.slice(startCol - 1, endCol - 1) ?? "";
    if (!/^impl\b/.test(header)) continue;
    let rest = header.slice(4).trimStart();
    if (rest.startsWith("<")) {
      const close = matching(rest, 0);
      if (close < 0) continue;
      rest = rest.slice(close + 1).trim();
    }
    const written = rest;
    if (!written || /\sfor\s/.test(` ${stripGenerics(written)} `)) continue;
    const owner = baseTypeOf(written);
    if (!/^[A-Za-z_]\w*$/.test(owner)) continue;
    for (const body of bodies) {
      const name = segmentsOf(body.path).pop()!;
      owners.set(owner, (owners.get(owner) ?? new Set()).add(name));
    }
  }
  return owners;
}

/** A callee's path as `CompiledCall.path` holds it: `<impl Error>` read as `Error`, generic arguments dropped. */
function pathOf(callee: string): string[] {
  return segmentsOf(callee)
    .filter((segment) => !segment.startsWith("<") || segment.startsWith("<impl "))
    .map((segment) => (segment.startsWith("<impl ") ? baseTypeOf(segment.slice(6, -1)) : stripGenerics(segment).trim()));
}

/**
 * The bodies in a dump, closures folded into the function that wrote them.
 *
 * A closure, an `async` block and an `async fn`'s own body are each printed as
 * a body of their own -- `later::{closure#0}` -- and each is part of what the
 * function they are written in calls. Left apart, `async fn later()` would be
 * a routine whose only call is building a future.
 *
 * `// MIR FOR CTFE` introduces the second copy of a `const fn`, the one
 * compile-time evaluation uses. It is the same function, and counting it
 * twice would make every `const fn` look ambiguous.
 */
function bodiesIn(mir: string): CompiledBody[] {
  const all: CompiledBody[] = [];
  let open: CompiledBody | undefined;
  let locals = new Map<string, string>();
  let skipping = false;
  let ctfe = false;
  /** Inside a `bbN: {` block, and the last line read in it: the block's terminator. */
  let block = false;
  let last: string | undefined;
  const fresh = (path: string, params: number): CompiledBody => ({
    path, params, calls: [], drops: 0, words: new Set(), mentions: new Set(), made: new Set(), built: new Set(), handedBack: new Set(),
    callWords: new Set(), listWhole: true,
  });
  for (const line of mir.split("\n")) {
    if (open || skipping) {
      if (line === "}") { open = undefined; skipping = false; block = false; continue; }
      if (!open) continue;
      if (BLOCK_OPENS.test(line)) { block = true; last = undefined; continue; }
      if (block && /^\s+\}$/.test(line)) {
        if (last === undefined || !ENDS_A_BLOCK.test(last)) open.listWhole = false;
        block = false;
        continue;
      }
      if (block && line.trim() !== "") last = line;
      readBodyLine(line, open, locals);
      continue;
    }
    if (line.startsWith("// MIR FOR CTFE")) { ctfe = true; continue; }
    if (line.startsWith(" ") || line.startsWith("//") || !line.endsWith("{")) continue;
    /*
     * `const f::promoted[0]: &Option<Kind> = {`: a constant rustc lifted out
     * of `f`'s body -- `c == Some(Kind::A)` compares against one. It is part
     * of what `f` writes (its aggregates, its names), so it is folded into
     * `f` like a closure is. It holds no calls: a call is never promoted out
     * of a function body.
     */
    const promoted = !ctfe ? line.match(/^const (.+)::promoted\[(\d+)\]: .* = \{$/) : null;
    if (promoted) {
      open = fresh(`${promoted[1]}::{promoted#${promoted[2]}}`, 0);
      locals = new Map();
      all.push(open);
      continue;
    }
    const header = line.match(/^(?:const )?fn (.*)$/);
    if (!header || ctfe) { skipping = true; ctfe = false; continue; }
    const split = splitHeader(header[1]!);
    if (!split) { skipping = true; continue; }
    open = fresh(split.path, (split.params.match(/(?:^|, )_\d+: /g) ?? []).length);
    locals = new Map();
    all.push(open);
  }

  /*
   * Fold, innermost first, so a closure inside a closure lands on its
   * function and not on the closure that was already folded away.
   */
  const byPath = new Map<string, CompiledBody[]>();
  for (const body of all) byPath.set(body.path, [...(byPath.get(body.path) ?? []), body]);
  const kept: CompiledBody[] = [];
  for (const body of all) {
    const segments = segmentsOf(body.path);
    const nested = segments.findIndex((segment) => /^\{[\w -]+#\d+\}$/.test(segment));
    if (nested < 0) { kept.push(body); continue; }
    const owners = byPath.get(segments.slice(0, nested).join("::")) ?? [];
    for (const owner of owners) {
      owner.calls.push(...body.calls);
      owner.drops += body.drops;
      for (const word of body.words) owner.words.add(word);
      for (const word of body.mentions ?? body.words) (owner.mentions ??= new Set()).add(word);
      for (const type of body.made) owner.made.add(type);
      for (const type of body.built) owner.built.add(type);
      for (const type of body.handedBack ?? []) (owner.handedBack ??= new Set()).add(type);
      for (const word of body.callWords) owner.callWords.add(word);
      owner.listWhole &&= body.listWhole;
    }
  }
  return kept;
}

/** `path(params) -> ret {` split at the parameter list's own parenthesis. */
function splitHeader(rest: string): { path: string; params: string } | undefined {
  let depth = 0;
  for (let index = 0; index < rest.length; index += 1) {
    const char = rest[index];
    if (char === "<" || char === "{" || char === "[") depth += 1;
    else if (char === ">" || char === "}" || char === "]") depth -= 1;
    else if (char === "(" && depth === 0) {
      const close = matching(rest, index);
      if (close < 0) return undefined;
      return { path: rest.slice(0, index), params: rest.slice(index + 1, close) };
    }
  }
  return undefined;
}

/** The index of the bracket closing the one at `open`, or -1. */
function matching(text: string, open: number): number {
  const pairs: Record<string, string> = { "(": ")", "<": ">", "{": "}", "[": "]" };
  const stack: string[] = [];
  for (let index = open; index < text.length; index += 1) {
    const char = text[index]!;
    if (char === "-" && text[index + 1] === ">") { index += 1; continue; }
    if (pairs[char]) stack.push(pairs[char]!);
    else if (char === stack[stack.length - 1]) {
      stack.pop();
      if (stack.length === 0) return index;
    }
  }
  return -1;
}

/** A path's `::` segments, not splitting inside `<..>` or `{..}`. */
function segmentsOf(written: string): string[] {
  const segments: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < written.length; index += 1) {
    const char = written[index];
    if (char === "-" && written[index + 1] === ">") { index += 1; continue; }
    if (char === "<" || char === "{" || char === "(" || char === "[") depth += 1;
    else if (char === ">" || char === "}" || char === ")" || char === "]") depth -= 1;
    else if (depth === 0 && char === ":" && written[index + 1] === ":") {
      segments.push(written.slice(start, index));
      start = index + 2;
      index += 1;
    }
  }
  segments.push(written.slice(start));
  return segments.filter((segment) => segment !== "");
}

/** A terminator that transfers control: `... -> [return: bb1, unwind continue];`. */
const TERMINATOR = /^\s+(.*) -> (?:\[[^\]]*\]|unwind [^;]*|bb\d+);$/;
/** Terminators that are not calls. `drop` is counted apart; the rest move control and run nothing. */
const NOT_A_CALL = /^(?:goto|switchInt|assert|falseEdge|falseUnwind|yield|drop)\b/;
/** `    bb3: {`, `    bb7 (cleanup): {`: a basic block, which always ends in one terminator. */
const BLOCK_OPENS = /^\s+bb\d+(?: \(cleanup\))?: \{$/;
/** A recognised last line of a block: a terminator `TERMINATOR` reads, or one that leaves the body. */
const ENDS_A_BLOCK = new RegExp(`${TERMINATOR.source}|^\\s+(?:return|unreachable|resume|abort|coroutine_drop|terminate(?:\\([^)]*\\))?);$`);

/** `let mut _3: std::vec::Vec<Widget>;` -- a local and its type, which MIR declares before any statement. */
const LOCAL = /^\s+let (?:mut )?(_\d+): (.+);$/;
/** `_3 = Widget { .. }`, `(_1.0: T) = Tagged(..)` -- an assignment whose value is an aggregate, not a call. */
const AGGREGATE = /^\s+\S.*? = (?:const )?((?:[A-Za-z_]\w*(?:::<.*?>)?::)*[A-Za-z_]\w*)(?:::<.*?>)?\s*[{(;]/;

/** The last path segment of a type, looking through references and pointers: `&mut a::Widget<T>` -> `Widget`. */
export function baseTypeOf(written: string): string {
  const bare = written.replace(/^(?:&(?:'\w+ )?(?:mut )?|\*(?:const|mut) )+/, "").trim();
  return segmentsOf(stripGenerics(bare)).pop()?.trim() ?? bare;
}

function readBodyLine(line: string, body: CompiledBody, locals: Map<string, string>): void {
  for (const word of line.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []) body.words.add(word);
  if (!/^\s+debug /.test(line)) {
    for (const word of line.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []) (body.mentions ??= new Set()).add(word);
  }
  const local = line.match(LOCAL);
  if (local) { locals.set(local[1]!, local[2]!); return; }
  const terminator = line.match(TERMINATOR);
  if (!terminator) {
    // Not a call, so a `Name {`, `Name(` or `Name;` on the right is a value built in place.
    const aggregate = line.match(AGGREGATE);
    if (aggregate && !/^(?:move|copy|const)$/.test(aggregate[1]!)) {
      const constant = /^\s+\S.*? = const /.test(line);
      const [owner, last] = segmentsOf(stripGenerics(aggregate[1]!)).slice(-2) as [string, string?];
      for (const segment of last === undefined ? [owner] : [owner, last]) body.made.add(segment);
      /*
       * What was built is one type. `HirFrame::ClassBytes(cls)` builds a
       * `HirFrame`, and its variant shares a name with the `ClassBytes`
       * struct the routine only wrapped (regex's `translate.rs`). Two
       * type-shaped segments are an enum and its variant; a lowercase one
       * first is a module, `hir::ClassBytes { .. }`.
       */
      if (!constant) body.built.add(last === undefined ? owner : /^[A-Z]/.test(owner) && /^[A-Z]/.test(last) ? owner : last);
    }
    return;
  }
  // Whatever a call writes into is a value it handed back.
  const destination = terminator[1]!.match(/^(_\d+) = /);
  const type = destination ? locals.get(destination[1]!) : undefined;
  if (type) {
    body.made.add(baseTypeOf(type));
    (body.handedBack ??= new Set()).add(baseTypeOf(type));
  }
  const written = terminator[1]!.replace(/^_\d+ = /, "");
  if (/^drop\(/.test(written)) { body.drops += 1; return; }
  if (NOT_A_CALL.test(written)) return;
  for (const word of written.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []) body.callWords.add(word);
  const call = callOf(written);
  if (call) body.calls.push(call);
}

/** What a call terminator calls, or `undefined` for a closure the body wrote itself. */
function callOf(written: string): CompiledCall | undefined {
  if (written.startsWith("asm!")) return { kind: "opaque", wrote: written };
  const callee = calleeOf(written);
  if (callee === undefined || /^(?:move |copy )?_\d+$/.test(callee) || callee.startsWith("(")) {
    return { kind: "opaque", wrote: written };
  }
  if (callee.startsWith("<")) {
    const close = matching(callee, 0);
    if (close < 0) return { kind: "opaque", wrote: written };
    const inner = callee.slice(1, close);
    const as = lastTopLevel(inner, " as ");
    const method = segmentsOf(callee.slice(close + 1))[0]?.replace(/<.*$/, "");
    if (as < 0 || !method) return { kind: "opaque", wrote: written };
    const self = inner.slice(0, as);
    const trait = stripGenerics(inner.slice(as + 4));
    const traitName = segmentsOf(trait).pop() ?? "";
    if (/^(?:Async)?Fn(?:Mut|Once)?$/.test(traitName)) {
      /*
       * Calling something through the `Fn` traits. A closure this body wrote
       * is folded in already, so calling it adds nothing. A function item --
       * `fn(u8) -> u8 {double}` -- names the function it is. Anything else is
       * a value somebody handed in, and it can be anything at all.
       */
      if (/^\{(?:closure|coroutine)@/.test(self) || self.startsWith("{async")) return undefined;
      const item = self.match(/\{([^{}]+)\}$/);
      if (self.startsWith("fn(") && item) {
        const name = segmentsOf(stripGenerics(item[1]!)).pop();
        if (name) return { kind: "named", name };
      }
      return { kind: "opaque", wrote: written };
    }
    return { kind: "named", name: method, through: self };
  }
  const name = segmentsOf(stripGenerics(callee)).pop();
  if (!name || !/^[A-Za-z_]\w*$/.test(name)) return { kind: "opaque", wrote: written };
  return { kind: "named", name, path: pathOf(callee) };
}

/** The callee in `callee(args)`, split at the argument list. */
function calleeOf(written: string): string | undefined {
  let depth = 0;
  for (let index = 0; index < written.length; index += 1) {
    const char = written[index];
    if (char === "-" && written[index + 1] === ">") { index += 1; continue; }
    if (char === "<" || char === "{" || char === "[") depth += 1;
    else if (char === ">" || char === "}" || char === "]") depth -= 1;
    else if (char === "(" && depth === 0) return index === 0 ? "(" : written.slice(0, index);
  }
  return undefined;
}

function lastTopLevel(text: string, needle: string): number {
  let depth = 0;
  let found = -1;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "-" && text[index + 1] === ">") { index += 1; continue; }
    if (char === "<" || char === "{" || char === "(" || char === "[") depth += 1;
    else if (char === ">" || char === "}" || char === ")" || char === "]") depth -= 1;
    else if (depth === 0 && text.startsWith(needle, index)) found = index;
  }
  return found;
}

/** `a::<T>::b` -> `a::::b`. A function type's `->` is not a bracket, and would close one. */
function stripGenerics(written: string): string {
  let out = written.replace(/->/g, "\u2192");
  let before: string;
  do { before = out; out = out.replace(/<[^<>]*>/g, ""); } while (out !== before);
  return out;
}

/* ------------------------------------------- a board's routine, in the dump */

/**
 * The bodies a routine in a file is, or why there is no saying.
 *
 * `not-compiled`  rustc never read the file: a binary target, an example, a
 *                 module a feature left out. Never "calls nothing".
 * `not-matched`   no single body is the declaration, or one is and its
 *                 parameter count disagrees. A function declared inside
 *                 another is matched under the path of the one holding it,
 *                 or bare when its name is unique (batch 8).
 * `switched-off`  `cfg` on the routine, on what holds it, or inside it. What
 *                 rustc read is one setting's body, and a call in another
 *                 setting's is not in it. Since #366 a `#[cfg(..)]` on one
 *                 statement, field or expression inside the body switches
 *                 off only that, and blocks only when the caller names no
 *                 head, or the region names one or holds a macro: anyhow's
 *                 vtable literal has a `#[cfg]` field that could call nothing.
 */
export type CompiledReading =
  /**
   * `generics` is every type parameter in scope at the declarations, `Self`
   * in a trait's: the names a call through a trait can be made on without
   * saying which type it is.
   */
  | {
    bodies: CompiledBody[];
    generics: Set<string>;
    /** Source ranges a `#[cfg(..)]` inside the body switched off, which rustc may not have read. */
    unbuilt: Array<{ start: number; end: number; runs: boolean }>;
  }
  | { why: "not-compiled" | "not-matched" | "switched-off" };

/**
 * Every declaration named `routine` in the file, each matched to its one
 * body -- the same "all of them" rule `closedBodyRefutes` applies to an
 * overload set, so a name two `impl` blocks both declare is answered for
 * both or not at all.
 *
 * How a declaration is found, by what rustc prints for it:
 *
 *   a method in an `impl`    the impl's own span: `<impl at src/a.rs:12:1: ..>`,
 *                            which starts on the `impl` keyword's line
 *   a trait's default body   `Trait::method`
 *   anything else            its module path, `parser::parse` -- or the bare
 *                            name, which rustc prints only for a name that is
 *                            unique in the crate
 */
export function compiledBodiesOf(
  crate: CompiledCrate,
  file: string,
  source: string,
  routine: string,
  /**
   * The names the caller asks about. With them, a region switched off inside
   * the body blocks only if it names one or holds a macro; without them, any
   * `cfg` in the body blocks, as it always did.
   */
  heads?: readonly string[],
): CompiledReading {
  if (!crate.files.has(file)) return { why: "not-compiled" };
  const tree = parseSource(source, "rust");
  if (!tree) return { why: "not-matched" };

  const declarations = declarationsNamed(tree.rootNode, routine);
  if (declarations.length === 0) return { why: "not-matched" };

  const bodies: CompiledBody[] = [];
  const generics = new Set<string>();
  const unbuilt: Array<{ start: number; end: number; runs: boolean }> = [];
  // `Self` too: `Self { .. }` builds the head without naming it, for `@builds`' use of this list.
  const couldCall = (region: Node): boolean => regionCouldCall(region, heads);
  for (const declaration of declarations) {
    if (declaration.switchedOff) return { why: "switched-off" };
    /*
     * `cfg` on the routine or on what holds it decides whether it exists, not
     * what it does. One declaration matched to one compiled body is the code
     * rustc built -- anyhow's `#[cfg(..)] fn construct_from_std`. Two of the
     * same name is a routine a setting swaps for another, and the list has
     * only one of them (#366).
     */
    if (declaration.gated && (heads === undefined || declarations.length > 1)) return { why: "switched-off" };
    if (declaration.regions.some(couldCall)) return { why: "switched-off" };
    for (const region of declaration.regions) unbuilt.push({ start: region.startIndex, end: region.startIndex + region.text.length, runs: regionRuns(region) });
    const body = bodyOf(crate, file, source, declaration, routine);
    if (!body || body.params !== parameterCount(declaration.node)) return { why: "not-matched" };
    bodies.push(body);
    for (const holder of [...declaration.ancestors, declaration.node]) {
      if (holder.type === "trait_item") generics.add("Self");
      const parameters = holder.childForFieldName("type_parameters")?.text ?? "";
      for (const match of parameters.matchAll(/(?:^<|,)\s*(?:const\s+)?([A-Za-z_]\w*)/g)) generics.add(match[1]!);
    }
  }
  return { bodies, generics, unbuilt };
}

/**
 * A struct, enum or union read as a caller (batch 7): the bodies of every
 * function written inside these `impl` blocks of one file, each matched to
 * its one body by `compiledBodiesOf`'s own rules. One that cannot be matched,
 * a function declared inside another, or a `cfg` that reaches one, and there
 * is no saying for the whole type. Whether the `impl`s here are the whole of
 * the type is the caller's question (`crateNotWhole`).
 */
export function compiledBodiesOfImpls(
  crate: CompiledCrate,
  file: string,
  source: string,
  impls: readonly Node[],
  heads?: readonly string[],
): CompiledReading {
  if (!crate.files.has(file)) return { why: "not-compiled" };
  const tree = parseSource(source, "rust");
  if (!tree || impls.length === 0) return { why: "not-matched" };
  const inside = (node: Node) => impls.some((impl) => node.startIndex >= impl.startIndex && node.endIndex <= impl.endIndex);
  const names = new Set<string>();
  let nested = false;
  const walk = (node: Node, inFunction: boolean): void => {
    const isFunction = node.type === "function_item";
    if (isFunction && node.childForFieldName("body")) {
      if (inFunction) nested = true;
      const name = node.childForFieldName("name")?.text;
      if (name) names.add(name);
    }
    for (let index = 0; index < node.childCount; index += 1) {
      const child = node.child(index);
      if (child) walk(child, inFunction || isFunction);
    }
  };
  for (const impl of impls) walk(impl, false);
  if (nested || names.size === 0) return { why: "not-matched" };
  const bodies: CompiledBody[] = [];
  const generics = new Set<string>();
  const unbuilt: Array<{ start: number; end: number; runs: boolean }> = [];
  const couldCall = (region: Node): boolean => regionCouldCall(region, heads);
  for (const name of names) {
    for (const declaration of declarationsNamed(tree.rootNode, name).filter((one) => inside(one.node))) {
      if (declaration.switchedOff || declaration.gated) return { why: "switched-off" };
      if (declaration.regions.some(couldCall)) return { why: "switched-off" };
      for (const region of declaration.regions) unbuilt.push({ start: region.startIndex, end: region.startIndex + region.text.length, runs: regionRuns(region) });
      const body = bodyOf(crate, file, source, declaration, name);
      if (!body || body.params !== parameterCount(declaration.node)) return { why: "not-matched" };
      bodies.push(body);
      for (const holder of [...declaration.ancestors, declaration.node]) {
        const parameters = holder.childForFieldName("type_parameters")?.text ?? "";
        for (const match of parameters.matchAll(/(?:^<|,)\s*(?:const\s+)?([A-Za-z_]\w*)/g)) generics.add(match[1]!);
      }
    }
  }
  return { bodies, generics, unbuilt };
}

/**
 * The `#[test]` functions of a Rust file that share their name with one that
 * is not a test, by node id: what `withoutTestNamesakes` leaves out, for the
 * text readers. `#[test]` (or `#[tokio::test]`) on the function, or
 * `#[cfg(test)]` on it or on what holds it.
 */
export function testNamesakes(root: Node): Set<number> {
  const byName = new Map<string, Array<{ id: number; test: boolean }>>();
  const visit = (node: Node, testOnly: boolean) => {
    let tested = false;
    for (let index = 0; index < node.childCount; index += 1) {
      const child = node.child(index);
      if (!child?.isNamed) continue;
      if (child.type === "attribute_item") {
        tested ||= TEST_ATTRIBUTE.test(child.text.trim()) || CFG_TEST.test(child.text.trim());
        continue;
      }
      if (child.type === "line_comment" || child.type === "block_comment") continue;
      const childTest = testOnly || tested;
      tested = false;
      const name = child.type === "function_item" ? child.childForFieldName("name")?.text : undefined;
      if (name && child.childForFieldName("body")) byName.set(name, [...(byName.get(name) ?? []), { id: child.id, test: childTest }]);
      visit(child, childTest);
    }
  };
  visit(root, false);
  const out = new Set<number>();
  for (const found of byName.values()) {
    if (!found.some((one) => !one.test)) continue;
    for (const one of found) if (one.test) out.add(one.id);
  }
  return out;
}

/** A function declaration, what holds it (outermost first), and whether `cfg` reaches it. */
interface Declaration {
  node: Node;
  ancestors: Node[];
  /** `cfg` on it, on a holder, or as a holder's inner attribute: whether it exists at all. */
  gated: boolean;
  /** `cfg` in its body other than as below: `cfg!()`, `cfg_attr`, an attribute with nothing after it. */
  switchedOff: boolean;
  /** Each statement, field or expression inside the body that one `#[cfg(..)]` switches on or off. */
  regions: Node[];
  /** `#[test]` on it, or `#[cfg(test)]` on it or on what holds it: code only a test build has. */
  test: boolean;
}

/** `#[test]`, `#[tokio::test]`: a test function. */
const TEST_ATTRIBUTE = /^#\[\s*(?:[A-Za-z_]\w*::)*test\s*\]$/;
/** `#[cfg(test)]`: an item only a test build compiles. */
const CFG_TEST = /^#\[\s*cfg\s*\(\s*test\s*\)\s*\]$/;

/**
 * Leave out the test functions that share the routine's name with one that
 * is not a test (batch 7; owner decision: tests are not product calls).
 * regex-syntax's `parse_set_class` has a `#[test] fn parse_set_class` in the
 * same file. Read as one routine, the test's calls were the routine's, and
 * rustc's list -- which a library build compiles without tests -- was
 * refused because two functions matched. A routine that is only ever a test
 * keeps every declaration.
 */
export function withoutTestNamesakes<T extends { test: boolean }>(found: T[]): T[] {
  return found.some((one) => !one.test) ? found.filter((one) => !one.test) : found;
}

const CFG = /\bcfg(?:_attr)?\b/;
/** An attribute that is exactly one `cfg(..)`: it switches the next item off or on, and nothing else. */
const CFG_ATTRIBUTE = /^#\[\s*cfg\s*\(/;
/**
 * What switches code in Rust, written in a function's text (batch 8): the
 * attributes `#[cfg(..)]` and `#[cfg_attr(..)]`, and the macro `cfg!(..)`.
 * Nothing else does. A local or a parameter called `cfg` is a name --
 * actix-web's `App::configure` has `let mut cfg = ServiceConfig::new()`, and
 * reading that word as a switch threw rustc's list of the whole struct away.
 * A macro needs a bracket after its `!`, so `cfg != x` is not one.
 */
const SWITCHES = /#\s*!?\s*\[\s*cfg(?:_attr)?\b|\bcfg_attr\b|\bcfg\s*!\s*[([{]/;

/** Whether a macro is invoked anywhere under `node`: `name!(..)`, or a `macro_rules!` written there. */
function holdsMacro(node: Node): boolean {
  // `cfg!(..)` expands to `true` or `false`: it runs nothing.
  if (isCfgMacro(node)) return false;
  if (node.type === "macro_invocation" || node.type === "macro_definition") return true;
  for (let index = 0; index < node.childCount; index += 1) {
    const child = node.child(index);
    if (child && holdsMacro(child)) return true;
  }
  return false;
}

/**
 * Whether a region switched off by `cfg` could run the head: it names one,
 * names `Self` (which builds or calls the head without naming it), or holds
 * a macro, whose expansion nobody compiled. A macro is a `macro_invocation`
 * in the syntax (batch 8): the `!` of `!flag` and of `a != b` is not one, and
 * reading it as one kept fd's `WorkerState` and bat's `print_input` from
 * their lists.
 */
function regionCouldCall(region: Node, heads: readonly string[] | undefined): boolean {
  return heads === undefined || holdsMacro(region)
    || /\bSelf\b/.test(region.text)
    || heads.some((name) => new RegExp(`(?<![\\w$])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w$])`).test(region.text));
}

/**
 * What may run nothing however it is read: a name, a path, a literal, a type,
 * a field written as `name: value`. Code a `#[cfg]` switched off runs only
 * what it writes, and none of these writes a call, an operator, a `?`, a
 * value going out of scope or a macro.
 */
const RUNS_NOTHING = /^(identifier|scoped_identifier|field_identifier|type_identifier|primitive_type|generic_function|generic_type|scoped_type_identifier|type_arguments|reference_type|lifetime|field_initializer|shorthand_field_initializer|string_literal|raw_string_literal|string_content|escape_sequence|char_literal|integer_literal|float_literal|boolean_literal|line_comment|block_comment|self|crate|super|mutable_specifier)$/;

/**
 * Whether a region the build left out may run something (batch 8): anything
 * but names, paths and literals. anyhow's `construct_from_adhoc` builds its
 * vtable with `#[cfg(..)] object_backtrace: no_backtrace,` -- a function named
 * as a value, which runs nothing there -- and must still be read past.
 */
function regionRuns(region: Node): boolean {
  if (!RUNS_NOTHING.test(region.type)) return true;
  for (let index = 0; index < region.childCount; index += 1) {
    const child = region.child(index);
    if (child?.isNamed && regionRuns(child)) return true;
  }
  return false;
}

/** Whether `node` is the macro `cfg!(..)`. */
function isCfgMacro(node: Node): boolean {
  if (node.type !== "macro_invocation") return false;
  const written = node.childForFieldName("macro")?.text.replace(/\s+/g, "") ?? "";
  return written === "cfg" || /^(?:::)?(?:std|core)::cfg$/.test(written);
}

/** Whether `cfg!(..)` is written anywhere under `node`. */
function holdsCfgMacro(node: Node): boolean {
  if (isCfgMacro(node)) return true;
  for (let index = 0; index < node.childCount; index += 1) {
    const child = node.child(index);
    if (child && holdsCfgMacro(child)) return true;
  }
  return false;
}

/**
 * The regions `#[cfg(..)]` attributes switch inside one function, or
 * `undefined` when `cfg` reaches it some other way -- `cfg!()`, `cfg_attr`,
 * an attribute with nothing after it. Each region is the next named sibling
 * of its attribute, read from the structure rather than a list of node types
 * (docs/reading-a-grammar.md), and what is left once every region and its
 * attribute is cut out must write no switch (`SWITCHES`): a `cfg` that is a
 * name, not an attribute or `cfg!`, switches nothing (batch 8). An `if`
 * whose condition holds `cfg!(..)` is a region too.
 */
function cfgRegions(fn: Node): Node[] | undefined {
  const regions: Node[] = [];
  const cut: Array<[number, number]> = [];
  let orphan = false;
  const visit = (node: Node) => {
    const named: Node[] = [];
    for (let index = 0; index < node.childCount; index += 1) {
      const child = node.child(index);
      if (child?.isNamed) named.push(child);
    }
    for (let index = 0; index < named.length; index += 1) {
      const child = named[index]!;
      if (child.type === "attribute_item" && CFG_ATTRIBUTE.test(child.text)) {
        let next = index + 1;
        while (next < named.length && (named[next]!.type === "attribute_item"
          || named[next]!.type === "line_comment" || named[next]!.type === "block_comment")) next += 1;
        const region = named[next];
        if (!region) { orphan = true; continue; }
        regions.push(region);
        cut.push([child.startIndex, child.startIndex + child.text.length], [region.startIndex, region.startIndex + region.text.length]);
        continue;
      }
      /*
       * `if cfg!(..) .. { .. } else { .. }` (batch 8). `cfg!` is a constant,
       * `true` or `false`, and both branches are compiled -- but rustc drops
       * the branch the constant rules out from the body it prints (clap's
       * `_build_self` has `if !cfg!(feature = "help") && ..`). So the whole
       * `if` is a region, like a `#[cfg]` statement: its calls may be missing
       * from the list, and the rest of the body is read as usual. `cfg!`
       * anywhere else -- a `let`, an argument -- still switches the routine off.
       */
      if (child.type === "if_expression") {
        const condition = child.childForFieldName("condition");
        if (condition && holdsCfgMacro(condition)) {
          regions.push(child);
          cut.push([child.startIndex, child.startIndex + child.text.length]);
          continue;
        }
      }
      visit(child);
    }
  };
  visit(fn);
  if (orphan) return undefined;
  let rest = "";
  let at = fn.startIndex;
  const offset = fn.startIndex;
  for (const [start, end] of cut.sort((a, b) => a[0] - b[0])) {
    if (start < at) { at = Math.max(at, end); continue; }
    rest += fn.text.slice(at - offset, start - offset);
    at = end;
  }
  rest += fn.text.slice(at - offset);
  return SWITCHES.test(rest) ? undefined : regions;
}

/**
 * Every function with a body named `routine`, walked down from the root so
 * each one arrives knowing what holds it -- the engine's `Node` has no
 * parent.
 *
 * `switchedOff` is `cfg` anywhere that decides which of the routine's code
 * rustc compiled: an attribute on it or on anything holding it, an inner
 * attribute of a module holding it, or `cfg` inside its own text -- `#[cfg]`
 * on a statement, `cfg!()`, `cfg_attr`.
 */
function declarationsNamed(root: Node, routine: string): Declaration[] {
  const found: Declaration[] = [];
  const visit = (node: Node, ancestors: Node[], off: boolean, testOnly: boolean) => {
    const children: Node[] = [];
    for (let index = 0; index < node.childCount; index += 1) {
      const child = node.child(index);
      if (child?.isNamed) children.push(child);
    }
    const inner = off || children.some((child) => child.type === "inner_attribute_item" && CFG.test(child.text));
    const holding = [...ancestors, node];
    let attributed = false;
    let tested = false;
    for (const child of children) {
      if (child.type === "attribute_item") {
        attributed ||= CFG.test(child.text);
        tested ||= TEST_ATTRIBUTE.test(child.text.trim()) || CFG_TEST.test(child.text.trim());
        continue;
      }
      if (child.type === "line_comment" || child.type === "block_comment") continue;
      const childOff = inner || attributed;
      const childTest = testOnly || tested;
      attributed = false;
      tested = false;
      if (child.type === "function_item" && child.childForFieldName("name")?.text === routine
        && child.childForFieldName("body")) {
        const regions = cfgRegions(child);
        found.push({
          node: child, ancestors: holding, gated: childOff, switchedOff: regions === undefined, regions: regions ?? [], test: childTest,
        });
      }
      visit(child, holding, childOff, childTest);
    }
  };
  visit(root, [], false, false);
  return withoutTestNamesakes(found);
}

function bodyOf(
  crate: CompiledCrate,
  file: string,
  source: string,
  declaration: Declaration,
  routine: string,
): CompiledBody | undefined {
  const modules: string[] = [];
  let holder: Node | undefined;
  const upward = [...declaration.ancestors].reverse();
  if (upward[0]?.type === "block" && upward[1]?.type === "function_item") return nestedBodyOf(crate, file, source, declaration, routine);
  for (const up of upward) {
    /*
     * Held by something other than a function's own block -- a closure, a
     * block inside the body: no answer. A function declared straight in
     * another's body is `nestedBodyOf`'s (batch 8).
     */
    if (up.type === "function_item" || up.type === "block" || up.type === "closure_expression") return undefined;
    if ((up.type === "impl_item" || up.type === "trait_item") && !holder) { holder = up; continue; }
    if (up.type === "mod_item") {
      const name = up.childForFieldName("name")?.text;
      if (!name) return undefined;
      modules.unshift(name);
    }
  }
  const only = (found: CompiledBody[]): CompiledBody | undefined => (found.length === 1 ? found[0] : undefined);

  if (holder?.type === "impl_item") {
    const line = source.slice(0, holder.startIndex).split("\n").length;
    return only((crate.byImpl.get(`${file}:${line}`) ?? []).filter((body) => segmentsOf(body.path).pop() === routine));
  }
  const named = crate.byName.get(routine) ?? [];
  if (holder?.type === "trait_item") {
    const trait = holder.childForFieldName("name")?.text;
    return only(named.filter((body) => {
      const segments = segmentsOf(body.path);
      return segments.length >= 2 && segments[segments.length - 2] === trait;
    }));
  }
  const within = modulePathOf(file, crate.root);
  if (!within) return undefined;
  const expected = [...within, ...modules, routine].join("::");
  const exact = named.filter((body) => segmentsOf(body.path).join("::") === expected);
  if (exact.length > 0) return only(exact);
  // The bare name: rustc trimmed the path because nothing else in the crate shares it.
  return named.length === 1 && segmentsOf(named[0]!.path).length === 1 ? named[0] : undefined;
}

/**
 * A function declared in another function's body (batch 8). rustc prints it
 * under the path of the function holding it -- `top::inner` -- or, like any
 * item whose name is unique among every crate it read, bare: `helper`, which
 * is how rayon's `bridge_producer_consumer::helper` and `join_context::call_a`
 * are printed. Before this, every such routine was "not matched".
 *
 * The holder's own body is found first, by the same rules; then the one body
 * printed under its path, or else the only body in the crate of that bare name
 * -- and only if the holder's body names it, so the bare one is not another
 * function of the name the build compiled instead. One under `cfg`, or held
 * by something other than a function's own block (a closure, an inner block),
 * is no answer.
 */
function nestedBodyOf(
  crate: CompiledCrate,
  file: string,
  source: string,
  declaration: Declaration,
  routine: string,
): CompiledBody | undefined {
  if (declaration.gated) return undefined;
  const holderNode = declaration.ancestors[declaration.ancestors.length - 2]!;
  const holderName = holderNode.childForFieldName("name")?.text;
  if (!holderName) return undefined;
  const holder = bodyOf(crate, file, source, {
    node: holderNode, ancestors: declaration.ancestors.slice(0, -2), gated: false, switchedOff: false, regions: [], test: false,
  }, holderName);
  if (!holder) return undefined;
  const named = crate.byName.get(routine) ?? [];
  const expected = [...segmentsOf(holder.path), routine].join("::");
  const exact = named.filter((body) => segmentsOf(body.path).join("::") === expected);
  if (exact.length > 0) return exact.length === 1 ? exact[0] : undefined;
  if (named.length === 1 && segmentsOf(named[0]!.path).length === 1 && holder.words.has(routine)) return named[0];
  return undefined;
}

/** `src/parser/mod.rs` under `src/lib.rs` -> `["parser"]`; `undefined` for a file outside the crate's tree. */
function modulePathOf(file: string, root: string): string[] | undefined {
  const relative = path.posix.relative(path.posix.dirname(root), file);
  if (relative.startsWith("..")) return undefined;
  if (relative === path.posix.basename(root)) return [];
  const segments = relative.replace(/\.rs$/, "").split("/");
  if (segments[segments.length - 1] === "mod") segments.pop();
  return segments.every((segment) => /^[A-Za-z_]\w*$/.test(segment)) ? segments : undefined;
}

function parameterCount(declaration: Node): number {
  const parameters = parametersOf(declaration);
  let count = 0;
  for (let index = 0; index < (parameters?.childCount ?? 0); index += 1) {
    const child = parameters!.child(index);
    if (child?.isNamed && !["attribute_item", "line_comment", "block_comment"].includes(child.type)) count += 1;
  }
  return count;
}

/* ------------------------------------------------ could it reach the head? */

/**
 * Why a compiled body cannot say the head is never called.
 *
 * `computed`           one call's target is a value
 * `same-name`          the body calls, or names, something called what the
 *                      head is called -- whose it is, rustc's list does not say
 *                      by name, and a trait call names no implementation at all
 * `abstract-receiver`  a call goes through a trait on a type parameter,
 *                      `Self`, `dyn` or `impl Trait` -- it runs whichever
 *                      implementation the value's type has, and that may be
 *                      the head, or call it
 * `called-implicitly`  the head is a method of a trait the repository does
 *                      not declare, on a type the body handles, and the
 *                      language or a library calls those without the name
 *                      being written: an operator, `?`, formatting, a drop
 */
export type CompiledWithheld = "computed" | "same-name" | "called-implicitly" | "abstract-receiver";

export function compiledRefutes(
  bodies: readonly CompiledBody[],
  head: {
    names: readonly string[];
    source: string;
    /** Whether a trait the head implements is declared in this repository. Its methods run only when called by name. */
    ownTrait?: (written: string) => boolean;
  },
  /** Type parameters in scope at the tail: `CompiledReading.generics`. */
  generics: ReadonlySet<string> = new Set(),
): { sites: number } | { why: CompiledWithheld } {
  const names = new Set(head.names);
  for (const body of bodies) {
    if (body.calls.some((call) => call.kind === "opaque")) return { why: "computed" };
  }
  /*
   * A call through a trait on a value whose type the body does not fix runs
   * whichever implementation that type has -- and that implementation may be
   * where the head is called. The text reading's rule for an interface
   * (docs/claim-vocabulary.md item 14), applied to the compiler's list: the
   * chain check that would turn such an arrow into "one level up" cannot
   * follow a call to an implementation nobody named.
   */
  const dispatched = (through: string): boolean => {
    const bare = through.replace(/^&(?:mut )?/, "").replace(/^'\w+ /, "");
    return /^(?:dyn|impl) /.test(bare) || bare.startsWith("<") || generics.has(bare.match(/^[A-Za-z_]\w*/)?.[0] ?? "");
  };
  /*
   * Only by a name the head has (batch 8). In Rust a call through a trait
   * runs a method of the name it calls -- `x.walk()` and `<T as Walks>::walk`
   * run a `walk`, inherent or a trait's, never a function of another name
   * (a function kept in a value is called through `Fn`, which is `opaque`
   * above). It is #351's rule for an interface, and `rustNamesWhatRuns`'s,
   * applied to rustc's list: fd's `CommandSet::new` iterates a type parameter
   * and was never a doubt about `job`. What the implementation then calls is
   * one level further, and a library's code running the head on the body's
   * behalf is `called-implicitly`'s, below.
   */
  for (const body of bodies) {
    if (body.calls.some((call) => call.kind === "named" && call.through !== undefined && dispatched(call.through)
      && names.has(call.name))) {
      return { why: "abstract-receiver" };
    }
  }
  for (const body of bodies) {
    if (body.calls.some((call) => call.kind === "named" && names.has(call.name))) return { why: "same-name" };
    if ([...names].some((name) => (body.mentions ?? body.words).has(name))) return { why: "same-name" };
  }
  const unwritten = traitImplsOf(head.source, names).filter((one) => !head.ownTrait?.(one.trait));
  for (const body of bodies) {
    /*
     * Nothing outside the crate runs for this body, so nothing runs a
     * library trait's method on its behalf (#434): every call it makes is
     * in the list, and none is the head. anyhow's `construct_from_adhoc`
     * builds a `MessageError` and hands it to `Error::construct`; it was
     * "might be formatted", and nothing it calls formats.
     */
    if (body.onlyHere) continue;
    for (const one of unwritten) {
      // A generic tail hands values of any type to library code that runs their traits' methods.
      if (one.blanket || generics.size > 0) return { why: "called-implicitly" };
      if (one.method === "drop" && body.drops > 0) return { why: "called-implicitly" };
      if (one.types.some((type) => body.words.has(type))) return { why: "called-implicitly" };
    }
  }
  return { sites: bodies.reduce((sum, body) => sum + body.calls.length, 0) };
}

/**
 * The name of a head routine the list calls by its own path, or `undefined`
 * (#434) -- a confirmation, never a refutation.
 *
 * clap writes `ok!(self.parse_long_arg(..))` and serde_json
 * `tri!(self.parse_decimal(..))`: calls inside a macro, which the text can
 * only doubt, and which rustc lists as `parser::parser::Parser::<'_>::
 * parse_long_arg(..)`. A name alone is not enough -- `Vec::push` and the
 * crate's own `push` are both `push` -- so the path has to be the head's:
 * the modules rustc gives the head's own body, then the type its `impl`
 * names, then the routine (a free function: its body's path as printed).
 *
 * Or the bare `Type::m` rustc writes when the type's name is unique among
 * every crate it read -- then it can only be the type the head's `impl` is
 * for, since only the crate declaring a type writes an inherent `impl` of it.
 *
 * Only an inherent `impl` or a free function. A trait method is called as
 * `<X as Trait>::m`, which may run a library's blanket implementation.
 */
export function ownCallIn(
  crate: CompiledCrate,
  bodies: readonly CompiledBody[],
  head: { file: string; source: string; names: readonly string[] },
): string | undefined {
  if (!crate.files.has(head.file)) return undefined;
  const tree = parseSource(head.source, "rust");
  if (!tree) return undefined;
  for (const name of head.names) {
    const paths = new Set<string>();
    for (const declaration of declarationsNamed(tree.rootNode, name)) {
      const body = bodyOf(crate, head.file, head.source, declaration, name);
      if (!body) continue;
      const holder = [...declaration.ancestors].reverse()
        .find((up) => up.type === "impl_item" || up.type === "trait_item");
      const segments = segmentsOf(body.path);
      if (!holder) {
        paths.add(segments.map((segment) => stripGenerics(segment).trim()).join("::"));
        continue;
      }
      if (holder.type !== "impl_item" || holder.childForFieldName("trait")) continue;
      const at = segments.findIndex((segment) => segment.startsWith("<impl at "));
      const owner = baseTypeOf(holder.childForFieldName("type")?.text ?? "");
      if (at < 0 || !/^[A-Za-z_]\w*$/.test(owner)) continue;
      if (at > 0) paths.add([...segments.slice(0, at), owner, name].join("::"));
      // rustc writes a type bare when its name is unique among every crate it read: only this one.
      paths.add(`${owner}::${name}`);
    }
    if (paths.size === 0) continue;
    const called = bodies.some((body) => body.calls.some((call) => call.kind === "named"
      && call.through === undefined && call.name === name && call.path !== undefined && paths.has(call.path.join("::"))));
    if (called) return name;
  }
  return undefined;
}

/** One of the head's routines that is a method of a trait implementation. */
export interface TraitImpl {
  method: string;
  /** The trait as written, generics stripped: `Add`, `fmt::Display`, `crate::t::Handler`. */
  trait: string;
  /** Every type named in the implementing type: `Wrapper<Item>` -> `Wrapper`, `Item`. */
  types: string[];
  /** `impl<T> Trait for T`: the implementing type is anything at all. */
  blanket: boolean;
}

/**
 * Which of the head's routines are trait methods, and on what type.
 *
 * `impl Add for V` puts `add` where `a + b` reaches it, `impl From<E> for
 * Error` where `?` does, `impl Display for Report` where `format!` does, and
 * `impl Drop for Guard` where the end of a scope does. None of them writes the
 * method's name in the caller, and the compiler's call goes to `add`,
 * `from_residual`, `new_display` and a `drop` terminator respectively -- and
 * a library's generic code (`sort`, `HashMap::insert`, `serde_json::to_string`)
 * runs a trait's method on the caller's behalf the same way.
 */
export function traitImplsOf(source: string, names: ReadonlySet<string>): TraitImpl[] {
  const found: TraitImpl[] = [];
  const tree = parseSource(source, "rust");
  if (!tree) return found;
  const visit = (node: Node) => {
    const trait = node.type === "impl_item" ? node.childForFieldName("trait") : null;
    if (trait) {
      const methods = node.childForFieldName("body");
      for (let index = 0; index < (methods?.childCount ?? 0); index += 1) {
        const method = methods!.child(index);
        const name = method?.type === "function_item" ? method.childForFieldName("name")?.text : undefined;
        if (!name || !names.has(name)) continue;
        const generics = new Set(node.childForFieldName("type_parameters")?.text.match(/(?<!')\b[A-Za-z_]\w*/g) ?? []);
        const written = (node.childForFieldName("type")?.text ?? "").replace(/'\w+/g, "");
        const words = (written.match(/[A-Za-z_]\w*/g) ?? []).filter((word) => !["dyn", "mut", "const"].includes(word));
        found.push({
          method: name,
          trait: stripGenerics(trait.text),
          types: words.filter((word) => !generics.has(word)),
          blanket: words.length === 0 || generics.has(words[0]!),
        });
      }
    }
    for (let index = 0; index < node.childCount; index += 1) {
      const child = node.child(index);
      if (child?.isNamed) visit(child);
    }
  };
  visit(tree.rootNode);
  return found;
}
