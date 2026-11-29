/**
 * The TypeScript referee for #227: what `tsc` itself says a receiver's type
 * is, asked at the exact position the reader asked about.
 *
 * Unlike `licence.ts`, which compares two *edge sets*, this compares two
 * *opinions about one expression* -- so the referee has to be handed the same
 * node the reader looked at, not a name it re-derives. `resolveReceiversIn`
 * already records the receiver's exact byte range as written at the call site
 * (`ReceiverSite.at`); this file's whole job is finding the `TS.Node` that
 * occupies that same range and asking the checker what it is.
 *
 * ## Why this lives in `src/engine` (#328)
 *
 * It used to sit in `scripts/lib`, which meant only the standalone
 * `check-drift` CLI could reach it -- the packaged build ships `src/` alone,
 * so the MCP server, the live board and `bench:planted` all ran the check
 * with no receiver resolver at all. A board checked the way people actually
 * check boards got a weaker answer than the same board checked from the CLI,
 * and every score this project quoted was the weaker one.
 *
 * ## Why `typescript` is required rather than imported
 *
 * `typescript` is a devDependency, and this module is now in the shipped
 * tree. A static `import ts from "typescript"` here would be hoisted into
 * every bundle that reaches this file -- including the MCP server's -- and a
 * consumer checking a Python or Rust repository has no reason to have
 * TypeScript installed. So the module is resolved at call time through
 * `createRequire` and its absence is an answer (`undefined`, no referee, the
 * check falls back to the text reading) rather than a crash on import. The
 * same trick `src/engine/parse.ts` already uses for its own optional load.
 *
 * One `TS.Program` per tree, built from the tree's own `tsconfig.json` when it
 * has one -- the same nearest-config discovery `licence.ts` uses, because a
 * receiver's real type depends on the same path aliases an import does. A
 * fresh `TS.Program` per file would repeat the same whole-project type-check
 * for every file in it; one per tree asks the compiler once and queries it
 * many times, which is what makes measuring a real corpus affordable at all.
 */
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import type * as TS from "typescript";

import { calleeCanHold, forgetsShape, type CalleeHead } from "./callee-type";
import { workspacePackages } from "./deps";
import type { Workspace } from "./workspace";

const require_ = createRequire(import.meta.url);

/**
 * The `typescript` module, or `undefined` when it is not installed here.
 *
 * Resolved once and remembered, including the failure: a repository without
 * TypeScript must not pay a failed module resolution per receiver asked
 * about. `null` is the remembered failure, so a second call answers from the
 * cache rather than re-trying.
 */
let loaded: typeof TS | null | undefined;
export function typescriptModule(): typeof TS | undefined {
  if (loaded === undefined) {
    try {
      loaded = require_("typescript") as typeof TS;
    } catch {
      loaded = null;
    }
  }
  return loaded ?? undefined;
}

export interface TsTypeAnswer {
  /** `checker.typeToString`, exactly as the compiler would print it. */
  text: string;
  /** The head of that string -- the part a resolver's own head-name is compared to. */
  head: string;
  /**
   * Where the type's own declaration lives, when the compiler can say --
   * `undefined` for a bare primitive (`string`, `number`) with no declaration
   * to point at. Absolute path, exactly as the compiler's own source file
   * object names it: inside `node_modules` for anything from a package,
   * inside the tree for anything the repository declares itself.
   *
   * Answers a question the type's printed *name* cannot: `Assertion` (from
   * `vitest`) and a repo's own `Assertion` class would print identically, and
   * only the declaring file tells them apart. This is what a resolver needs
   * to say "definitely not from this repository" without re-deriving it from
   * a name a person happened to write down somewhere in the file's own text.
   */
  declaringFile?: string;
  /**
   * Whether the type's own first declaration is a concrete class -- `false`
   * for an interface, an abstract class, or a bare type parameter, `true`
   * for everything else including when there is no declaration to inspect.
   *
   * #233's guard, not #227's: a receiver typed as an interface can name a
   * file that agrees with a wrong placement, because the method actually
   * reached at runtime can live on a different class than the one the
   * declared type names (docs/claim-vocabulary.md item 14's own caveat). A
   * placement resting on this answer being `false` is a placement resting on
   * asking the wrong question, not a wrong answer to the right one.
   */
  concrete: boolean;
}

/**
 * Whether a type's first declaration names a concrete class rather than an
 * interface, an abstract class, or a bare type parameter (#233).
 *
 * Scoped to exactly the shape item 14 named, not a broader "can this be
 * trusted" heuristic: a type alias, an enum, a plain object type and a
 * function all count as concrete here, because none of them is the specific
 * hazard this guards against -- a declared type whose *methods* can be
 * satisfied by more than one class, so the file the type is declared in is
 * not necessarily the file its call lands in.
 */
function isConcreteDeclaration(ts: typeof TS, declaration: TS.Declaration): boolean {
  if (ts.isInterfaceDeclaration(declaration) || ts.isTypeParameterDeclaration(declaration)) {
    return false;
  }
  if (ts.isClassDeclaration(declaration) || ts.isClassExpression(declaration)) {
    return !(ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Abstract);
  }
  return true;
}

/**
 * Whether a call "go to definition" landed on runs there, rather than on
 * whatever a runtime puts in its place (#351).
 *
 * Only a function with a body can say so, written as one or given as the
 * value a `const` or a class's own field is declared with -- ShapeCache's
 * `static delete = (element) => {...}` is excalidraw's spelling of a method. A
 * signature -- an interface's, an overload's, an `abstract` method's -- has
 * nothing to run, and a `let` or a field declared only by its type runs
 * whatever was last put in it. And a member held by a class
 * `isConcreteDeclaration` refuses is the receiver rule's own hazard, at the
 * member.
 */
function runsWhereDeclared(ts: typeof TS, declaration: TS.Declaration): boolean {
  const bound = (ts.isVariableDeclaration(declaration)
      && ts.isVariableDeclarationList(declaration.parent)
      && (declaration.parent.flags & ts.NodeFlags.Const))
    || ts.isPropertyDeclaration(declaration);
  const routine = bound ? (declaration as TS.VariableDeclaration | TS.PropertyDeclaration).initializer : declaration;
  if (!routine || !ts.isFunctionLike(routine) || !(routine as TS.FunctionLikeDeclaration).body) return false;
  if (ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Abstract) return false;
  const holder = declaration.parent;
  if (ts.isClassDeclaration(holder) || ts.isClassExpression(holder)) return isConcreteDeclaration(ts, holder);
  return true;
}

export interface TsReferee {
  /** `undefined` when no node in the program spans exactly this range: the file was not part of the program, or the range does not land on an expression the checker has an opinion about (whitespace, a comment, a syntax error). */
  typeAt(file: string, start: number, end: number): TsTypeAnswer | undefined;
  /**
   * Where the symbol *at this exact position* is declared -- `getSymbolAtLocation`,
   * the same call a "go to definition" makes, not `getTypeAtLocation`. The
   * two ask different questions: `typeAt` on `x` in `x.foo()` says what kind
   * of thing `x` is; this, asked at `foo`'s own range, says where the method
   * actually being called is declared. They can legitimately disagree --
   * `x`'s declared type can be an interface one file declares while the
   * concrete method invoked at runtime lives on whatever class implements
   * it elsewhere, a gap no static checker closes either. `undefined` for the
   * same reasons `typeAt` returns it, plus a symbol the checker resolves to
   * more than one declaration (an overloaded signature) reporting only the
   * first.
   */
  symbolDeclarationAt(file: string, start: number, end: number): string | undefined;
  /**
   * `symbolDeclarationAt`'s question with the declaration's 0-based line kept,
   * taken from the declaration's own name where it has one. `measure:calls`
   * needs the line (#254): a file can declare two routines, and only the line
   * says which one "go to definition" landed on.
   *
   * `concrete` is `false` when the declaration is a member something else
   * stands in for at runtime -- declared in an interface or a type literal,
   * marked `abstract`, or held by an abstract class -- the same line
   * `isConcreteDeclaration` draws for a receiver's type (#351).
   */
  symbolDeclarationLocationAt(file: string, start: number, end: number): { file: string; line: number; concrete: boolean } | undefined;
  /**
   * What the name declared at exactly this range is (#343): whether a value of
   * its type can be called, and whether the name is a type. `undefined` for a
   * range the program does not cover; either half `undefined` where the
   * checker itself cannot say.
   */
  kindAt(file: string, start: number, end: number): { callable?: boolean; type?: boolean } | undefined;
  /**
   * Whether the name declared at exactly this range could be rendered as a
   * JSX component (#363): `true` or `false` on the compiler's word, and
   * `undefined` wherever it cannot say. See `renderableAt`.
   */
  renderableAt(file: string, start: number, end: number): boolean | undefined;
  /**
   * Every class and interface the class named at exactly this range derives
   * from, at any depth -- `extends` and `implements` -- as absolute files and
   * 0-based lines of each one's name (#362's review). The walk stops at a
   * parent outside the tree. `undefined` when a parent is one the compiler
   * gives no class for: `any`, an error, a mixin's anonymous part.
   */
  ancestorsAt(file: string, start: number, end: number): Array<{ file: string; line: number }> | undefined;
  /**
   * What the type of the name or expression at exactly this range is made of
   * (#393, `compiler-questions.ts`): each class, interface, enum and alias it
   * names, through unions, type arguments, signatures, anonymous object
   * members and a type parameter's bound. Absolute files, 0-based lines of
   * each declaration's name; a part with no declaration is named only.
   */
  typePartsAt(file: string, start: number, end: number): TsTypeParts | undefined;
  /**
   * Whether the type declared at exactly this range can be used where the
   * type declared on `target`'s line is expected (#393) -- the compiler's own
   * assignability, which is what "conforms" means where nobody wrote
   * `implements`. `undefined` for a generic on either side, whose answer
   * depends on arguments nobody gave.
   */
  fitsAt(file: string, start: number, end: number, target: { file: string; line: number }): boolean | undefined;
  /**
   * The file the module specifier at exactly this range resolves to (#393),
   * by the program's own resolution: `paths`, package `exports`, a
   * workspace's links, `import x = require()`. Absolute and with symlinks
   * resolved, so a workspace package linked into `node_modules` names its
   * home in the tree.
   */
  importTargetAt(file: string, start: number, end: number): string | undefined;
  /**
   * Where the member `name` of the value at exactly this range is declared
   * (#393): one entry per declaration, across a union's members. A
   * well-known symbol is written `[Symbol.iterator]`.
   */
  memberAt(file: string, start: number, end: number, name: string): Array<{ file: string; line: number }> | undefined;
  /**
   * Whether the value called at exactly this range could be the head (calls
   * research 2026-11, `callee-type.ts`): `false` only when the compiler says
   * none of the head's declarations fits the called value's type, or the
   * head is a class's `constructor` and the call has no `new`; `undefined`
   * wherever the types cannot say. Absolute files; `head.at` names a
   * function with no name by its range in `head.file`.
   */
  calleeCanHoldAt(file: string, start: number, end: number, head: CalleeHead): boolean | undefined;
  /**
   * Whether a name written as a value on this 1-based line is handed to
   * something that forgets what it is -- `any`, `unknown`, `Function`,
   * `object`, `{}`, a free type variable -- or is cast. `undefined` when the
   * file is not in a program, or the line writes none of the names as a value.
   */
  forgetsShapeAt(file: string, line: number, names: readonly string[]): boolean | undefined;
}

/** `TsReferee.typePartsAt`'s answer: `TypeParts` before `referee.ts` makes its paths relative. */
export interface TsTypeParts {
  parts: Array<{ name: string; file?: string; line?: number }>;
  whole: boolean;
}

const SKIP_DIRECTORIES = new Set([
  "node_modules", ".git", "dist", "build", "coverage", ".next", ".nuxt",
  ".output", ".turbo", ".yarn", ".cache", "out", "vendor",
]);
const SOURCE = /\.(ts|tsx|js|jsx|mts|cts|mjs|cjs)$/;

function sourceFiles(root: string): string[] {
  const files: string[] = [];
  const walk = (directory: string): void => {
    let entries: string[];
    try { entries = readdirSync(directory); } catch { return; }
    for (const entry of entries) {
      if (entry.startsWith(".") && entry !== ".") continue;
      if (SKIP_DIRECTORIES.has(entry)) continue;
      const full = path.join(directory, entry);
      let info;
      try { info = statSync(full); } catch { continue; }
      if (info.isDirectory()) walk(full);
      else if (SOURCE.test(entry) && info.size <= 1_000_000) files.push(full);
    }
  };
  walk(root);
  return files;
}

/**
 * The head of a **TypeScript** type string, in `checker.typeToString`'s own
 * printed form.
 *
 * Not shared with `headOfPython` in this same file on purpose, even though
 * both exist to answer the same question: the two printers use `[` for
 * unrelated things. TypeScript's compiler never prints `Array<Foo>` -- its
 * canonical form for an array is the postfix `Foo[]`, and for
 * `ReadonlyArray<Foo>` it is `readonly Foo[]`; pyright's `[` is a generic
 * argument list, `list[Node]`, the same role TypeScript's `<...>` plays.
 * Splitting on `[` here to catch a TypeScript array truncated `Foo[]` at the
 * bracket and left the element name behind; splitting on it for Python
 * dropped the bracket TypeScript never has and returned the whole
 * `list[Node]` unsplit. `measure:resolution`'s first full run hit both, in
 * opposite directions, from the same shared function -- which is the reason
 * there are two now.
 *
 * An inline object type (`{ board: string; ... }`) is reported as `Object`
 * for the same reason a bracket split is wrong for it: splitting on the
 * first `[` or `<` found *inside* one, rather than only at the top level,
 * truncated the string mid-field and called the result a disagreement with a
 * real type.
 */
export function headOfTs(typeText: string): string {
  // `import("/abs/path").Config` -- the compiler's own way of naming a type it
  // had to resolve through a module, printed whenever the type is not in
  // scope by its bare name at the position asked. The name after the dot is
  // what a person would call it.
  const qualified = typeText.match(/^import\([^)]*\)\.(.+)$/);
  const text = (qualified ? qualified[1]! : typeText).trim();
  if (/^readonly\s+.*\[\]$/.test(text)) return "ReadonlyArray";
  if (/\[\]$/.test(text)) return "Array";
  if (text.startsWith("{")) return "Object";
  if (text.startsWith("[")) return "Array"; // a tuple, which is one at runtime.
  return text.split(/[<(]/)[0]!.trim();
}

/**
 * The head of a **pyright** type string -- `list[Node]`, `Dict[str, Row]`,
 * `Config`. Pyright's generic argument list is bracketed the way
 * TypeScript's is angled, so the split includes `[` here and must not
 * include it in `headOfTs`. See that function's doc for why they are not one.
 */
export function headOfPython(typeText: string): string {
  return typeText.trim().split(/[<[(]/)[0]!.trim();
}

/** The options a tree with no `tsconfig.json` of its own is read under. */
function defaultOptions(ts: typeof TS): TS.CompilerOptions {
  return {
    allowJs: true, checkJs: false, target: ts.ScriptTarget.Latest,
    module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    skipLibCheck: true, noEmit: true, jsx: ts.JsxEmit.Preserve,
  };
}

/**
 * The nearest enclosing `tsconfig.json` to `file`, walking up and caching by
 * directory -- the same algorithm `scripts/lib/licence.ts`'s `optionsFinder`
 * already uses for a different question (module resolution options), ported
 * here because `ts.findConfigFile` searches upward from wherever it starts
 * and never descends into a subdirectory. Calling it once on the *tree root*
 * -- what this file did before -- finds a package's own config only when the
 * root itself is a package. A monorepo's config lives in each package
 * (`apps/app/tsconfig.json`, `packages/ui/tsconfig.json`, ...), all of them
 * children of the root that search would never reach, so every file in one
 * silently built with no `paths`, no aliases, nothing but this file's
 * defaults -- and `measure:resolution`'s first monorepo run under-reported
 * tier 2 for exactly this reason before it was named.
 */
function configFinder(ts: typeof TS): (file: string) => string | undefined {
  const byDirectory = new Map<string, string | undefined>();
  return (file: string): string | undefined => {
    let directory = path.dirname(file);
    const seen: string[] = [];
    for (;;) {
      if (byDirectory.has(directory)) {
        const cached = byDirectory.get(directory);
        for (const each of seen) byDirectory.set(each, cached);
        return cached;
      }
      seen.push(directory);
      const candidate = path.join(directory, "tsconfig.json");
      if (ts.sys.fileExists(candidate)) {
        for (const each of seen) byDirectory.set(each, candidate);
        return candidate;
      }
      const parent = path.dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
    for (const each of seen) byDirectory.set(each, undefined);
    return undefined;
  };
}

function programFrom(ts: typeof TS, configPath: string | undefined, fallbackFiles: string[]): TS.Program {
  let options = defaultOptions(ts);
  let rootNames = fallbackFiles;
  if (configPath) {
    const read = ts.readConfigFile(configPath, ts.sys.readFile);
    if (!read.error && read.config) {
      const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, path.dirname(configPath));
      options = { ...parsed.options, allowJs: true, skipLibCheck: true, noEmit: true };
      if (parsed.fileNames.length > 0) rootNames = parsed.fileNames;
    }
  }
  return ts.createProgram(rootNames, options);
}

/**
 * One program per package, not per tree -- see `configFinder`'s doc for why a
 * single program silently loses every monorepo package's own config. Every
 * source file under `root` is grouped by its nearest enclosing `tsconfig.json`
 * (or the shared no-config bucket when it has none), so a package's `paths`
 * reach the files that declared them and nowhere else -- the same scope a
 * real build would give them.
 *
 * Built lazily, one or two at a time, not all up front. A monorepo can have
 * dozens of packages, and building every one's full program eagerly --
 * binding it against everything its own `node_modules` pulls in -- is what
 * turned this measurement's first real monorepo run (`mundane`, 22 packages)
 * into an out-of-memory crash the moment it had real dependencies installed.
 *
 * ## The cache, and why it grew past two (#234)
 *
 * `typeAt`'s own callers usually ask about one package's receivers together
 * before moving to the next, which is the locality a cache of two was sized
 * for. A live `@calls` check does not: `mundane` alone has 23 packages, and
 * measured cold, spreading 24 queries across the tree the way a diagram
 * spanning several packages would cost **~10 seconds**, almost all of it
 * repeatedly building and discarding programs the cache had already built
 * once and evicted before the next query needed it back. `PROGRAM_CACHE_SIZE`
 * is bigger for exactly that reason -- large enough to hold a realistic
 * repository's packages at once, not so large that a pathological one (a
 * true monorepo of hundreds) holds every checker in memory forever.
 *
 * ## Staying correct while staying warm
 *
 * A cached program answers questions about the source text as it stood the
 * moment the program was built, and a long-lived caller keeps asking after
 * that text has changed -- editing is the whole point of an editor. Silently
 * answering from stale text is worse than being slow (a wrong answer nobody
 * can see is wrong), so every `programFor` call re-verifies a cache hit
 * before trusting it: `mtimeMs` on every one of that program's own in-tree
 * source files, checked against the snapshot taken when it was built. A
 * `node_modules` file is left out of the snapshot on purpose -- it does not
 * change without a reinstall, which invalidates far more than one cached
 * program and is not this cache's job to detect -- so the check stays cheap:
 * a `stat` per file the program actually declares, not a reparse of any of
 * them, which is what makes it worth doing on every query rather than on a
 * timer or a filesystem watch. TypeScript's own incremental/watch APIs
 * (`ts.createWatchProgram`) were the first thing checked instead of building
 * this: they buy correct, efficient re-binding of only what changed, at the
 * cost of a live OS-level file watch per program that a one-shot CLI
 * invocation would have to tear down cleanly before it could exit, for a
 * problem this cache does not have yet -- nothing here keeps a process
 * alive on its own. Worth revisiting if a persistent caller (the MCP
 * server) ever holds one of these across many edits without exiting
 * between them.
 */
/**
 * Whether nothing edits the trees asked about while this process lives:
 * `BOARD_AI_TREES_STILL=1`, set by the measurements (`bench:planted`,
 * `measure:compiler-true`), whose pinned clones nobody writes while they run.
 * A built program is then trusted without `stillFresh`, which stats every
 * file of the program on every question: on typeorm, 3,607 files and some
 * 13,000 questions, that was 64% of the bench's time for the project (250 s
 * against 91 s, the same report; 2026-11-26). The product never sets it, so
 * an editor's checks still see every edit.
 */
const treesHoldStill = (): boolean => process.env.BOARD_AI_TREES_STILL === "1";

export function createTsReferee(root: string): TsReferee | undefined {
  const ts = typescriptModule();
  return ts ? buildReferee(ts, root) : undefined;
}

/*
 * The body, with the compiler handed in rather than looked up.
 *
 * Split from `createTsReferee` so the module is a parameter: narrowing a
 * `typeof ts | undefined` local does not survive into the hoisted function
 * declarations below it, and every one of them needs the module.
 */
function buildReferee(ts: typeof TS, root: string): TsReferee {
  const files = sourceFiles(root);
  const findConfig = configFinder(ts);

  const configOf = new Map<string, string>();
  const filesByConfig = new Map<string, string[]>();
  for (const file of files) {
    const config = findConfig(file) ?? "";
    configOf.set(file, config);
    const list = filesByConfig.get(config) ?? [];
    list.push(file);
    filesByConfig.set(config, list);
  }

  const PROGRAM_CACHE_SIZE = 24;
  interface CachedProgram {
    program: TS.Program;
    checker: TS.TypeChecker;
    /** `mtimeMs` of every in-tree file this program was built from, at build time. */
    snapshot: Map<string, number>;
  }
  const programCache = new Map<string, CachedProgram>();

  /** The in-tree files a built program actually declares, `node_modules` left out. */
  function snapshotOf(program: TS.Program): Map<string, number> {
    const snapshot = new Map<string, number>();
    for (const sourceFile of program.getSourceFiles()) {
      const fileName = sourceFile.fileName;
      if (isOutsideTree(fileName, root)) continue;
      try {
        snapshot.set(fileName, statSync(fileName).mtimeMs);
      } catch {
        // Deleted between the walk and now: absence itself is the signal a
        // fresh build would also see, so it is left out rather than guessed at.
      }
    }
    return snapshot;
  }

  /** Whether every file a cached program was built from still reads the way it did then. */
  function stillFresh(snapshot: Map<string, number>): boolean {
    for (const [fileName, mtimeMs] of snapshot) {
      try {
        if (statSync(fileName).mtimeMs !== mtimeMs) return false;
      } catch {
        return false; // deleted since the program was built
      }
    }
    return true;
  }

  function build(configPath: string): CachedProgram {
    const program = programFrom(ts, configPath || undefined, filesByConfig.get(configPath) ?? []);
    return { program, checker: program.getTypeChecker(), snapshot: snapshotOf(program) };
  }

  function programFor(configPath: string): { program: TS.Program; checker: TS.TypeChecker } {
    const cached = programCache.get(configPath);
    if (cached && (treesHoldStill() || stillFresh(cached.snapshot))) {
      programCache.delete(configPath); // re-insert to mark most-recently-used
      programCache.set(configPath, cached);
      return cached;
    }
    const entry = build(configPath);
    programCache.set(configPath, entry);
    if (programCache.size > PROGRAM_CACHE_SIZE) {
      const oldest = programCache.keys().next().value;
      if (oldest !== undefined) programCache.delete(oldest);
    }
    return entry;
  }

  function typeAt(file: string, start: number, end: number): TsTypeAnswer | undefined {
    const configPath = configOf.get(file);
    if (configPath === undefined) return undefined; // not a file this tree's walk ever saw
    const { program, checker } = programFor(configPath);
    const sourceFile = program.getSourceFile(file);
    if (!sourceFile) return undefined;
    const node = findNodeAt(ts, sourceFile, start, end);
    if (!node) return undefined;
    let type: TS.Type;
    try {
      type = checker.getTypeAtLocation(node);
    } catch {
      return undefined;
    }
    const text = checker.typeToString(type, node, ts.TypeFormatFlags.NoTruncation);
    let declaringFile: string | undefined;
    let concrete = true;
    try {
      /*
       * `type.getSymbol()` only -- never `type.aliasSymbol`. A type alias's
       * own declaration site is not where a *value* of that type lives: a
       * `type Bucket = "a" | "b" | "c"` alias declared in one file backs a
       * receiver that is, underneath, a plain string everywhere it is used,
       * and `row.bucket.padEnd(10)` calls `String.prototype.padEnd` --
       * external, whatever file `Bucket` itself happens to be written in.
       * Found by this measurement's own safety check (#226): the alias
       * fallback placed that call at the alias's file, and the referee,
       * asking about `padEnd` directly, correctly said external.
       */
      const declaration = type.getSymbol()?.getDeclarations()?.[0];
      declaringFile = declaration?.getSourceFile().fileName;
      if (declaration) concrete = isConcreteDeclaration(ts, declaration);
    } catch {
      declaringFile = undefined;
    }
    return { text, head: headOfTs(text), declaringFile, concrete };
  }

  function symbolDeclarationLocationAt(file: string, start: number, end: number): { file: string; line: number; concrete: boolean } | undefined {
    const configPath = configOf.get(file);
    if (configPath === undefined) return undefined;
    const { program, checker } = programFor(configPath);
    const sourceFile = program.getSourceFile(file);
    if (!sourceFile) return undefined;
    const node = findNodeAt(ts, sourceFile, start, end);
    if (!node) return undefined;
    try {
      const symbol = checker.getSymbolAtLocation(node);
      const real = symbol && (symbol.flags & ts.SymbolFlags.Alias) ? checker.getAliasedSymbol(symbol) : symbol;
      const declaration = real?.getDeclarations()?.[0];
      if (!declaration) return undefined;
      const declaredIn = declaration.getSourceFile();
      /*
       * The declaration's own *name*, not the node it opens: a routine's
       * leading doc comment is part of its declaration, so `getStart` on the
       * declaration itself points at the comment's first line and a caller
       * reading that line to see what is declared there reads prose.
       */
      const named = (declaration as TS.NamedDeclaration).name ?? declaration;
      const { line } = declaredIn.getLineAndCharacterOfPosition(named.getStart(declaredIn));
      return { file: declaredIn.fileName, line, concrete: runsWhereDeclared(ts, declaration) };
    } catch {
      return undefined;
    }
  }

  /** `symbolDeclarationLocationAt`'s own file-only projection (#254). */
  function symbolDeclarationAt(file: string, start: number, end: number): string | undefined {
    return symbolDeclarationLocationAt(file, start, end)?.file;
  }

  function kindAt(file: string, start: number, end: number): { callable?: boolean; type?: boolean } | undefined {
    const configPath = configOf.get(file);
    if (configPath === undefined) return undefined;
    const { program, checker } = programFor(configPath);
    const sourceFile = program.getSourceFile(file);
    if (!sourceFile) return undefined;
    const node = findNodeAt(ts, sourceFile, start, end);
    if (!node) return undefined;
    try {
      const found = checker.getSymbolAtLocation(node);
      if (!found) return undefined;
      const symbol = found.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(found) : found;
      return {
        callable: callableType(ts, checker, checker.getTypeAtLocation(node)),
        type: (symbol.flags & ts.SymbolFlags.Type) !== 0,
      };
    } catch {
      return undefined;
    }
  }

  /*
   * What the compiler wrote when asked `renderableAt`, per program: a program
   * is rebuilt whenever a file it read changes, so the program itself is the
   * key that goes stale at the right moment.
   */
  const rendered = new WeakMap<TS.Program, Map<string, boolean | undefined>>();

  /**
   * Whether the name declared here is a component (#363): something `@builds`
   * may point at though it is a function and not a type.
   *
   * A component is a fact about the function, not about how any one caller
   * renders it -- `<Widget />`, `createElement(Widget)`, `memo(Widget)`, an
   * alias, a prop a child renders are all the same component. So nothing
   * about the caller is read, and no wrapper is named. The compiler is asked
   * the question itself: the file is checked again with a few lines written
   * at its end, and what those lines compile to is the answer.
   *
   * ```
   * const BoardControl__: any = null;
   * <BoardControl__ {...({} as any)} />;           the control: can JSX be written here at all?
   * const BoardProbe__ = Widget;                  the name, capitalised: <widget/> would be an HTML tag
   * const boardProps__: object | null | undefined  a component takes an object of props, or none
   *   = null as any as <Widget's first parameter>;
   * const BoardOne__ = (props: any) =>             and what it returns can be rendered:
   *   Widget(props);                               a one-argument wrapper, typed as returning
   * <BoardOne__ {...({} as any)} />;               what Widget returns, stands as a JSX element
   * ```
   *
   * **Both halves, because either alone is too generous.** React's own types
   * let a component return a number or a promise, so `parse(s: string):
   * number` and an `async` loader compile as elements; what rules them out is
   * a string where the props go. And a function taking an object is not a
   * component if what it returns cannot be rendered.
   *
   * **The wrapper, rather than `<Widget />` itself**, because a render function
   * handed to `forwardRef` takes `(props, ref)`, and JSX will not call a
   * function that needs two arguments. People draw that function as the
   * component, and it is one in every sense but its arity, so the arity is
   * what the wrapper takes away: the question is only what it returns.
   *
   * `false` is only said on an error the name itself caused. The alias line
   * failing (the name is not in scope at the end of the file), any syntax the
   * rewritten file does not parse (a `.ts` file's `<T>x` cast read as JSX), or
   * the control failing (classic JSX with no `React` in scope, which fails
   * every element alike) are the compiler unable to say, and read as no
   * answer. So is a control that type-checks as `any`: no JSX types in the
   * program, where every function would pass.
   */
  function renderableAt(file: string, start: number, end: number): boolean | undefined {
    const configPath = configOf.get(file);
    if (configPath === undefined) return undefined;
    const { program, checker } = programFor(configPath);
    const sourceFile = program.getSourceFile(file);
    if (!sourceFile) return undefined;
    const name = findNodeAt(ts, sourceFile, start, end);
    if (!name || !ts.isIdentifier(name)) return undefined;
    const key = `${file}:${start}`;
    const known = rendered.get(program) ?? new Map<string, boolean | undefined>();
    rendered.set(program, known);
    if (known.has(key)) return known.get(key);
    let answer: boolean | undefined;
    try {
      /*
       * Where the return type is not known the probe still has its say: a
       * string where the props go rules a function out whatever it returns,
       * and in an untyped program that line is most of what it can tell.
       */
      if (rendersNothing(program) && returnsKnown(checker, name)) {
        answer = false;
      } else {
        const reach = reachOf(name);
        answer = reach === undefined ? undefined : probeRenderable(program, sourceFile, reach);
      }
    } catch {
      answer = undefined;
    }
    known.set(key, answer);
    return answer;
  }

  /** `rendersNothing`'s answer per program, which goes stale with it. */
  const jsxFreePrograms = new WeakMap<TS.Program, boolean>();

  /**
   * Whether nothing in this program can render a function as a component
   * (missed map 2026-11b, pattern 1c): no JSX is written in any of its own
   * files, and no file it reads -- its libraries included -- declares a JSX
   * namespace for any JSX to be typed by.
   *
   * A function is made as a component only by rendering it, and rendering is
   * JSX or a call typed by a JSX library. A program with neither renders
   * nothing, which is the no-JSX-types reading `probeRenderable` already
   * makes when its control compiles as `any`. That reading was reached only
   * where the probe could write JSX into the file at all, and in immer, tRPC,
   * drizzle and mobx it could not: classic JSX with no `React` in scope fails
   * every element, a `.ts` file's `<T>x` casts do not parse as TSX, and a
   * function inside another is not in scope at the end of the file. Each of
   * those is the probe unable to ask, in a program where there was nothing to
   * ask about. So here it is answered without a probe, by what the function
   * returns, exactly as that branch answers it.
   *
   * "No JSX written" is read off the compiler's own trees, not file names:
   * TypeScript parses JSX in `.tsx`, `.jsx` and `.js` files, and a `.js` file
   * with an element in it counts. A file the program reads from a library is
   * never searched for elements, only for a JSX namespace, matched in its
   * text -- a namespace mentioned in a comment keeps this `false`, which only
   * costs an answer.
   */
  function rendersNothing(program: TS.Program): boolean {
    const known = jsxFreePrograms.get(program);
    if (known !== undefined) return known;
    let free = true;
    const asked = filesTheProgramAsksFor(program);
    for (const one of program.getSourceFiles()) {
      if (/\b(?:namespace|module)\s+JSX\b/.test(one.text)) {
        /*
         * A JSX namespace in a file the program reads only because its package
         * is installed -- TypeScript loads every `@types` package by itself --
         * types no JSX the program writes, and renders nothing. Only one a
         * file of the program asks for can.
         */
        if (asked && !asked.has(one.fileName)) continue;
        free = false;
        break;
      }
      if (one.isDeclarationFile || program.isSourceFileFromExternalLibrary(one)) continue;
      if (one.languageVariant === ts.LanguageVariant.JSX && writesJsx(one)) { free = false; break; }
    }
    jsxFreePrograms.set(program, free);
    return free;
  }

  /**
   * The files the program reads because something asks for them -- a root
   * file, an import, a reference, a type directive -- from a file it reads
   * for that reason too. A file read only because its package is installed
   * (TypeScript's automatic `@types` inclusion) is left out, and so is what
   * only it asks for. Undefined where the compiler keeps no reasons; then
   * every file counts, as before.
   */
  function filesTheProgramAsksFor(program: TS.Program): Set<string> | undefined {
    const reasons = (program as unknown as { getFileIncludeReasons?: () => { forEach(f: (v: Array<{ kind: number; file?: string }>, k: string) => void): void } })
      .getFileIncludeReasons?.();
    const kinds = (ts as unknown as { FileIncludeKind?: Record<string, number> }).FileIncludeKind;
    if (!reasons || !kinds) return undefined;
    const byPath = new Map<string, Array<{ kind: number; file?: string }>>();
    reasons.forEach((list, key) => byPath.set(key, list));
    const nameOf = new Map<string, string>();
    for (const one of program.getSourceFiles()) nameOf.set((one as unknown as { path: string }).path, one.fileName);
    const asked = new Set<string>();
    let grew = true;
    while (grew) {
      grew = false;
      for (const [key, list] of byPath) {
        if (asked.has(key)) continue;
        const yes = list.some((one) => one.kind === kinds.RootFile || one.kind === kinds.LibFile || one.kind === kinds.LibReferenceDirective
          || one.kind === kinds.SourceFromProjectReference || one.kind === kinds.OutputFromProjectReference
          || ((one.kind === kinds.Import || one.kind === kinds.ReferenceFile || one.kind === kinds.TypeReferenceDirective)
            && one.file !== undefined && asked.has(one.file)));
        if (yes) { asked.add(key); grew = true; }
      }
    }
    return new Set([...asked].map((key) => nameOf.get(key) ?? key));
  }

  /** Whether this file writes a JSX element or fragment anywhere. */
  function writesJsx(file: TS.SourceFile): boolean {
    let found = false;
    const visit = (node: TS.Node): void => {
      if (found) return;
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) { found = true; return; }
      ts.forEachChild(node, visit);
    };
    visit(file);
    return found;
  }

  /**
   * Whether the compiler knows what the function named here returns, under
   * every signature it has: the condition `probeRenderable`'s no-JSX branch
   * puts on "false". An `any` or `unknown` return -- an untyped `.js` file --
   * is no answer.
   */
  function returnsKnown(checker: TS.TypeChecker, name: TS.Identifier): boolean {
    const signatures = checker.getTypeAtLocation(name).getCallSignatures();
    const vague = (type: TS.Type) => (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0;
    return signatures.length > 0 && signatures.every((one) => !vague(one.getReturnType()));
  }

  /**
   * How the end of the file reaches the declaration this name opens: the name
   * itself, or through the class that holds it -- `Router.prototype["explore"]`
   * for a method, `Router["create"]` for a static one. A bracket, because it
   * reaches a `private` member where a dot is refused. Anything else is
   * reached by its name or not at all, and the compiler says which.
   */
  function reachOf(name: TS.Identifier): string | undefined {
    const member = name.parent;
    if (!member || !(ts.isMethodDeclaration(member) || ts.isPropertyDeclaration(member)) || member.name !== name) {
      return name.text;
    }
    const holder = member.parent;
    if (!ts.isClassDeclaration(holder) || !holder.name) return undefined;
    const outer = reachOf(holder.name);
    if (outer === undefined) return undefined;
    const isStatic = ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static;
    return `${outer}${isStatic ? "" : ".prototype"}[${JSON.stringify(name.text)}]`;
  }

  function probeRenderable(program: TS.Program, sourceFile: TS.SourceFile, reach: string): boolean | undefined {
    /*
     * The control first: the compiler reports some things about JSX once per
     * file, on the first element it meets -- a `jsx-runtime` it cannot find --
     * and that has to land on the element that tells us so.
     */
    const lines = [
      "const BoardControl__: any = null;",
      "const boardControl__ = <BoardControl__ {...({} as any)} />;",
      `const BoardProbe__ = ${reach};`,
      "const boardProps__: object | null | undefined = null as any as "
        + "(Parameters<typeof BoardProbe__> extends [infer P, ...any[]] ? P : {});",
      "const BoardOne__ = (props: any) => "
        + "(BoardProbe__ as unknown as (...args: any[]) => ReturnType<typeof BoardProbe__>)(props);",
      "<BoardOne__ {...({} as any)} />;",
      // Read, so a project that makes an unused name an error has none here.
      "void [boardControl__, boardProps__];",
    ];
    // Each line opens with `;` so nothing above it can run on into it.
    const starts: number[] = [];
    let text = `${sourceFile.text}\n`;
    for (const line of lines) {
      starts.push(text.length);
      text += `;${line}\n`;
    }
    const lineOf = (at: number) => starts.filter((one) => one <= at).length - 1;

    const options = { ...program.getCompilerOptions() };
    if (options.jsx === undefined) options.jsx = ts.JsxEmit.Preserve;
    const host = ts.createCompilerHost(options, true);
    const readSource = host.getSourceFile.bind(host);
    host.getSourceFile = (fileName, languageVersion, onError, shouldCreate) => {
      if (path.resolve(fileName) === path.resolve(sourceFile.fileName)) {
        return ts.createSourceFile(fileName, text, languageVersion, true, ts.ScriptKind.TSX);
      }
      /*
       * The files already read are handed back rather than parsed again, all
       * but one kind: where a workspace installs one package twice, the
       * compiler keeps the second copy as a redirect to the first, and refuses
       * one handed back (vuejs-core threw on every question). The field is the
       * one its own assertion reads.
       */
      const known = program.getSourceFile(fileName);
      if (known && !(known as { redirectInfo?: unknown }).redirectInfo) return known;
      return readSource(fileName, languageVersion, onError, shouldCreate);
    };
    const probe = ts.createProgram({ rootNames: program.getRootFileNames(), options, host, oldProgram: program });
    const probed = probe.getSourceFile(sourceFile.fileName);
    if (!probed || probe.getSyntacticDiagnostics(probed).length > 0) return undefined;

    const failed = new Set<number>();
    for (const diagnostic of probe.getSemanticDiagnostics(probed)) {
      if (diagnostic.category !== ts.DiagnosticCategory.Error) continue;
      if (diagnostic.start === undefined || diagnostic.start < starts[0]!) continue;
      failed.add(lineOf(diagnostic.start));
    }
    if (failed.has(0) || failed.has(1) || failed.has(2) || failed.has(4) || failed.has(6)) return undefined;
    if (failed.has(3)) return false;
    const checker = probe.getTypeChecker();
    const typeOfLine = (index: number): TS.Type | undefined => {
      const statement = probed.statements.find((one) => one.getStart(probed) === starts[index]! + 1);
      const declared = statement && ts.isVariableStatement(statement)
        ? statement.declarationList.declarations[0] : undefined;
      return declared ? checker.getTypeAtLocation(declared.name) : undefined;
    };
    const vague = (type: TS.Type | undefined) => !type || (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0;
    if (!vague(typeOfLine(1))) return !failed.has(5);
    /*
     * No JSX types in this program: the control is an `any`, and so is every
     * element, so the element line passes whatever stands in it. What is left
     * to go on is what the function returns. Where the compiler knows it --
     * `createVNodeCall` returns a `VNodeCall` -- nothing this program can see
     * renders it, since nothing it can see renders anything. Where it does
     * not -- an untyped `.jsx` file, whose `<div />` is itself an `any` --
     * that is no answer.
     */
    const signatures = typeOfLine(2)?.getCallSignatures() ?? [];
    return signatures.length > 0 && signatures.every((one) => !vague(one.getReturnType())) ? false : undefined;
  }

  function ancestorsAt(file: string, start: number, end: number): Array<{ file: string; line: number }> | undefined {
    const configPath = configOf.get(file);
    if (configPath === undefined) return undefined;
    const { program, checker } = programFor(configPath);
    const sourceFile = program.getSourceFile(file);
    if (!sourceFile) return undefined;
    const node = findNodeAt(ts, sourceFile, start, end);
    if (!node) return undefined;
    try {
      const found = checker.getSymbolAtLocation(node);
      const symbol = found && found.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(found) : found;
      if (!symbol || !(symbol.flags & ts.SymbolFlags.Class)) return undefined;
      const ancestors: Array<{ file: string; line: number }> = [];
      const seen = new Set<TS.Symbol>([symbol]);
      /** The classes a written parent is: one, or each part of a mixin's intersection. */
      const classesOf = (type: TS.Type): TS.Symbol[] | undefined => {
        if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return undefined;
        if (type.isIntersection()) {
          const parts = type.types.map(classesOf);
          return parts.some((part) => part === undefined) ? undefined : parts.flat() as TS.Symbol[];
        }
        const own = type.getSymbol();
        return own && own.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface) ? [own] : undefined;
      };
      const walk = (klass: TS.Symbol): boolean => {
        for (const declaration of klass.getDeclarations() ?? []) {
          if (!ts.isClassLike(declaration) && !ts.isInterfaceDeclaration(declaration)) continue;
          for (const clause of declaration.heritageClauses ?? []) {
            for (const written of clause.types) {
              const parents = classesOf(checker.getTypeAtLocation(written));
              if (!parents) return false;
              for (const parent of parents) {
                if (seen.has(parent)) continue;
                seen.add(parent);
                for (const one of parent.getDeclarations() ?? []) {
                  if (!ts.isClassLike(one) && !ts.isInterfaceDeclaration(one)) continue;
                  const declaredIn = one.getSourceFile();
                  const named = one.name ?? one;
                  const { line } = declaredIn.getLineAndCharacterOfPosition(named.getStart(declaredIn));
                  ancestors.push({ file: declaredIn.fileName, line });
                }
                // A parent outside the tree derives from nothing in it.
                const home = parent.getDeclarations()?.[0]?.getSourceFile().fileName;
                if (home !== undefined && isOutsideTree(home, root)) continue;
                if (!walk(parent)) return false;
              }
            }
          }
        }
        return true;
      };
      return walk(symbol) ? ancestors : undefined;
    } catch {
      return undefined;
    }
  }

  /** The program, checker and node for an exact range, or `undefined` where there is none. */
  function located(file: string, start: number, end: number) {
    const configPath = configOf.get(file);
    if (configPath === undefined) return undefined;
    const { program, checker } = programFor(configPath);
    const sourceFile = program.getSourceFile(file);
    if (!sourceFile) return undefined;
    const node = findNodeAt(ts, sourceFile, start, end);
    return node ? { program, checker, sourceFile, node } : undefined;
  }

  function typePartsAt(file: string, start: number, end: number): TsTypeParts | undefined {
    const found = located(file, start, end);
    if (!found) return undefined;
    try {
      return typePartsOf(ts, found.checker, found.checker.getTypeAtLocation(found.node));
    } catch {
      return undefined;
    }
  }

  function fitsAt(file: string, start: number, end: number, target: { file: string; line: number }): boolean | undefined {
    const found = located(file, start, end);
    if (!found) return undefined;
    const { program, checker, node } = found;
    try {
      const sourceSymbol = checker.getSymbolAtLocation(node);
      const home = program.getSourceFile(target.file);
      const declaration = home && typeDeclarationOnLine(ts, home, target.line);
      const wantedSymbol = declaration && checker.getSymbolAtLocation(declaration.name);
      const source = declaredTypeOf(ts, checker, sourceSymbol);
      const wanted = declaredTypeOf(ts, checker, wantedSymbol);
      if (source && wanted) return checker.isTypeAssignableTo(source, wanted);
      /*
       * A generic at either end (#416): whether it fits depends on type
       * arguments a bare declaration has none of. One answer does not -- a
       * member the wanted type requires and this one has no member of that
       * name for, whatever either is instantiated with. vue's
       * `ReactiveEffect<T = any>` has no `dep`, so it is no
       * `ComputedRefImpl`. Never a yes.
       */
      return lacksARequiredMember(ts, checker, declaredShapeOf(ts, checker, sourceSymbol), declaredShapeOf(ts, checker, wantedSymbol))
        ? false
        : undefined;
    } catch {
      return undefined;
    }
  }

  function importTargetAt(file: string, start: number, end: number): string | undefined {
    const found = located(file, start, end);
    if (!found || !ts.isStringLiteralLike(found.node)) return undefined;
    try {
      const options = found.program.getCompilerOptions();
      const mode = ts.getModeForUsageLocation(found.sourceFile, found.node, options);
      const specifier = found.node.text;
      const resolve = (host: TS.ModuleResolutionHost) => ts.resolveModuleName(
        specifier, file, options, host, undefined, undefined, mode,
      ).resolvedModule?.resolvedFileName;
      const sibling = siblingPackage(specifier);
      const resolved = resolve(ts.sys) ?? (sibling ? resolve(linkedTo(ts.sys, sibling.name, sibling.home)) : undefined);
      if (!resolved) return undefined;
      return ts.sys.realpath ? ts.sys.realpath(resolved) : resolved;
    } catch {
      return undefined;
    }
  }

  /**
   * The workspace package an import names, when it is one of this
   * repository's own (#416): `@tanstack/query-core` from `react-query`. A
   * fresh clone has not linked it into `node_modules`, so the compiler finds
   * nothing there -- and the import the text could not place stays unplaced
   * with the compiler asked.
   */
  let siblings: Map<string, string> | undefined;
  function siblingPackage(specifier: string): { name: string; home: string } | undefined {
    if (specifier.startsWith(".") || specifier.startsWith("/")) return undefined;
    const parts = specifier.split("/");
    const name = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
    siblings ??= workspacePackages(diskWorkspace(root));
    const home = siblings.get(name);
    return home === undefined ? undefined : { name, home: path.join(root, home) };
  }

  function memberAt(file: string, start: number, end: number, name: string): Array<{ file: string; line: number }> | undefined {
    const found = located(file, start, end);
    if (!found) return undefined;
    const { checker, node } = found;
    try {
      const declarations: Array<{ file: string; line: number }> = [];
      const type = checker.getTypeAtLocation(node);
      for (const member of type.isUnion() ? type.types : [type]) {
        // `null` and `undefined` in a union run nothing: the operator throws or
        // short-circuits, and neither is a routine somebody drew.
        if (member.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void)) continue;
        if (member.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return undefined;
        const concrete = member.flags & ts.TypeFlags.TypeParameter ? checker.getBaseConstraintOfType(member) : member;
        if (!concrete || concrete.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return undefined;
        const property = propertyNamed(ts, checker, checker.getApparentType(concrete), name);
        for (const declaration of property?.getDeclarations() ?? []) declarations.push(nameLocation(declaration));
      }
      return declarations;
    } catch {
      return undefined;
    }
  }

  function calleeCanHoldAt(file: string, start: number, end: number, head: CalleeHead): boolean | undefined {
    const found = located(file, start, end);
    if (!found) return undefined;
    try {
      return calleeCanHold(ts, found.program, found.checker, found.node, head);
    } catch {
      return undefined;
    }
  }

  function forgetsShapeAt(file: string, line: number, names: readonly string[]): boolean | undefined {
    const configPath = configOf.get(file);
    if (configPath === undefined) return undefined;
    try {
      const { program, checker } = programFor(configPath);
      const sourceFile = program.getSourceFile(file);
      return sourceFile ? forgetsShape(ts, checker, sourceFile, line, names) : undefined;
    } catch {
      return undefined;
    }
  }

  return {
    typeAt, symbolDeclarationAt, symbolDeclarationLocationAt, kindAt, renderableAt, ancestorsAt,
    typePartsAt, fitsAt, importTargetAt, memberAt, calleeCanHoldAt, forgetsShapeAt,
  };
}

/**
 * The file system, with `node_modules/<name>` everywhere read as the
 * workspace package's own directory: what `npm install` links there (#416).
 * Only reads go through it, and only to resolve one import.
 */
function linkedTo(sys: TS.System, name: string, home: string): TS.ModuleResolutionHost {
  const marker = `${path.sep}node_modules${path.sep}${name.split("/").join(path.sep)}`;
  const mapped = (file: string): string => {
    const at = file.indexOf(marker);
    if (at < 0) return file;
    const rest = file.slice(at + marker.length);
    return rest === "" || rest.startsWith(path.sep) ? home + rest : file;
  };
  // The folders on the way in, which a fresh clone has none of either.
  const scope = name.startsWith("@") ? `${path.sep}${name.split("/")[0]}` : "";
  const onTheWay = (directory: string) => directory.endsWith(`${path.sep}node_modules`)
    || (scope !== "" && directory.endsWith(`${path.sep}node_modules${scope}`));
  return {
    fileExists: (file) => sys.fileExists(mapped(file)),
    readFile: (file) => sys.readFile(mapped(file)),
    directoryExists: (directory) => onTheWay(directory) || sys.directoryExists(mapped(directory)),
    realpath: (file) => (sys.realpath ? sys.realpath(mapped(file)) : mapped(file)),
    getDirectories: (directory) => sys.getDirectories(mapped(directory)),
    getCurrentDirectory: () => sys.getCurrentDirectory(),
  };
}

/** A `Workspace` on the disk under `root`, for the readers that take one. */
function diskWorkspace(root: string): Workspace {
  return {
    resolve: (relative) => {
      const absolute = path.resolve(root, relative);
      return absolute === root || absolute.startsWith(`${root}${path.sep}`) ? absolute : undefined;
    },
    stat: (absolute) => {
      try { return statSync(absolute).isDirectory() ? "directory" : "file"; } catch { return "missing"; }
    },
    read: (absolute) => readFileSync(absolute, "utf8"),
    list: (absolute) => {
      try { return readdirSync(absolute); } catch { return []; }
    },
  };
}

/** A declaration's file and the 0-based line of its own name -- not of a doc comment above it. */
function nameLocation(declaration: TS.Declaration): { file: string; line: number } {
  const home = declaration.getSourceFile();
  const named = (declaration as TS.NamedDeclaration).name ?? declaration;
  return { file: home.fileName, line: home.getLineAndCharacterOfPosition(named.getStart(home)).line };
}

/** What a symbol declares as a type, or `undefined` for anything not a type, or generic. */
function declaredTypeOf(ts: typeof TS, checker: TS.TypeChecker, found: TS.Symbol | undefined): TS.Type | undefined {
  if (!found) return undefined;
  const symbol = found.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(found) : found;
  // An enum too: nothing but its own members is one of it, and the compiler can say so (#393).
  if (!(symbol.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface | ts.SymbolFlags.TypeAlias | ts.SymbolFlags.Enum))) return undefined;
  // A generic's answer depends on its arguments, and a bare declaration has none.
  const generic = symbol.getDeclarations()?.some((one) =>
    (ts.isClassLike(one) || ts.isInterfaceDeclaration(one) || ts.isTypeAliasDeclaration(one))
    && (one.typeParameters?.length ?? 0) > 0);
  return generic ? undefined : checker.getDeclaredTypeOfSymbol(symbol);
}

/**
 * What a class or interface declares, generic or not: its members, with any
 * type parameter left as itself. For a question about member names only.
 */
function declaredShapeOf(ts: typeof TS, checker: TS.TypeChecker, found: TS.Symbol | undefined): TS.Type | undefined {
  if (!found) return undefined;
  const symbol = found.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(found) : found;
  if (!(symbol.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface))) return undefined;
  return checker.getDeclaredTypeOfSymbol(symbol);
}

/**
 * Whether `wanted` requires a member `source` has nothing of that name for
 * (#416): then no instantiation of either makes `source` fit. Asked only of
 * two classes or interfaces whose every base the compiler could read, and
 * never of a `source` that takes any name through an index signature.
 */
function lacksARequiredMember(
  ts: typeof TS, checker: TS.TypeChecker, source: TS.Type | undefined, wanted: TS.Type | undefined,
): boolean {
  if (!source || !wanted) return false;
  const opaque = (type: TS.Type): boolean => {
    if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return true;
    if (!type.isClassOrInterface()) return false;
    return (checker.getBaseTypes(type) ?? []).some(opaque);
  };
  if (opaque(source) || opaque(wanted) || checker.getIndexInfosOfType(source).length > 0) return false;
  const has = new Set(checker.getPropertiesOfType(source).map((one) => one.escapedName));
  return checker.getPropertiesOfType(wanted).some((one) => !(one.flags & ts.SymbolFlags.Optional) && !has.has(one.escapedName));
}

/** The class, interface, type alias or enum whose name starts on this 0-based line, at any depth. */
function typeDeclarationOnLine(
  ts: typeof TS, sourceFile: TS.SourceFile, line: number,
): { name: TS.Identifier } | undefined {
  let found: { name: TS.Identifier } | undefined;
  const visit = (node: TS.Node): void => {
    if (found) return;
    if ((ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)
      || ts.isEnumDeclaration(node)) && node.name
      && sourceFile.getLineAndCharacterOfPosition(node.name.getStart(sourceFile)).line === line) {
      found = { name: node.name };
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

/**
 * The property `name` on a type, where `[Symbol.iterator]` names the
 * well-known symbol: the compiler stores those as `__@iterator@<id>`, and the
 * id differs between programs.
 */
function propertyNamed(ts: typeof TS, checker: TS.TypeChecker, type: TS.Type, name: string): TS.Symbol | undefined {
  const wellKnown = /^\[Symbol\.(\w+)\]$/.exec(name);
  if (!wellKnown) return checker.getPropertyOfType(type, name);
  const prefix = `__@${wellKnown[1]}@`;
  return checker.getPropertiesOfType(type).find((one) => String(one.escapedName).startsWith(prefix));
}

/**
 * `typePartsAt`'s walk (#393): every declared type the compiler's type names,
 * and whether it could see all of it.
 *
 * Into a union's members, a reference's type arguments, an alias's
 * arguments, a signature's parameters and return, and an anonymous object
 * type's members -- `make: () => Engine` and `{ engine: Engine }` are made of
 * an `Engine`. Not into a *named* type's own members: a `Car` field is made
 * of `Car`, not of what `Car` holds.
 *
 * A type parameter is its bound. One with no bound is a part nobody can name,
 * as are `any`, `unknown` and an error: those make the answer partial, never
 * a no.
 */
function typePartsOf(ts: typeof TS, checker: TS.TypeChecker, root: TS.Type): TsTypeParts {
  const TYPE = ts.SymbolFlags.Class | ts.SymbolFlags.Interface | ts.SymbolFlags.Enum | ts.SymbolFlags.TypeAlias;
  const parts: TsTypeParts["parts"] = [];
  const named = new Set<string>();
  let whole = true;
  const seen = new Set<TS.Type>();

  const add = (found: TS.Symbol): boolean => {
    const symbol = found.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(found) : found;
    if (!(symbol.flags & TYPE)) return false;
    const declaration = symbol.getDeclarations()?.[0];
    const place = declaration ? nameLocation(declaration) : undefined;
    const key = place ? `${place.file}:${place.line}` : symbol.name;
    if (!named.has(key)) {
      named.add(key);
      parts.push({ name: symbol.name, ...place });
    }
    return true;
  };

  const visit = (type: TS.Type, depth: number): void => {
    if (seen.has(type)) return;
    seen.add(type);
    if (depth > 12) { whole = false; return; }
    if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) { whole = false; return; }
    if (type.flags & ts.TypeFlags.Instantiable) {
      const bound = checker.getBaseConstraintOfType(type);
      if (!bound || bound === type) { whole = false; return; }
      visit(bound, depth + 1);
      return;
    }
    if (type.aliasSymbol) add(type.aliasSymbol);
    for (const argument of type.aliasTypeArguments ?? []) visit(argument, depth + 1);
    if (type.flags & ts.TypeFlags.EnumLiteral && !type.isUnion()) {
      const base = checker.getBaseTypeOfLiteralType(type);
      if (base !== type) visit(base, depth + 1);
      return;
    }
    const symbol = type.getSymbol();
    const namesAType = symbol !== undefined && add(symbol);
    if (type.isUnionOrIntersection()) {
      for (const member of type.types) visit(member, depth + 1);
      return;
    }
    if (!(type.flags & ts.TypeFlags.Object)) return;
    if ((type as TS.ObjectType).objectFlags & ts.ObjectFlags.Reference) {
      for (const argument of checker.getTypeArguments(type as TS.TypeReference)) visit(argument, depth + 1);
    }
    if (namesAType) return;
    for (const signature of [...type.getCallSignatures(), ...type.getConstructSignatures()]) {
      for (const parameter of signature.getParameters()) visit(checker.getTypeOfSymbol(parameter), depth + 1);
      visit(signature.getReturnType(), depth + 1);
    }
    for (const property of type.getProperties().slice(0, 64)) visit(checker.getTypeOfSymbol(property), depth + 1);
  };

  visit(root, 0);
  return { parts, whole };
}

/**
 * Whether a value of this type can be called (#343): `false` only when the
 * checker can see every type it may hold and none of them can be.
 *
 * Each member of a union is its own question, because the checker answers a
 * union's call signatures only when every member has one: `(() => void) |
 * undefined` has none, and is plainly something a caller calls. Any member
 * callable makes the value callable.
 *
 * A call signature and a construct signature both count -- a class held in a
 * variable is called with `new`, and `@calls` into one is a board to read.
 * So does anything assignable to the global `Function`, which declares no
 * signature of its own and is callable all the same: `name?: Function |
 * string` is a field somebody calls.
 *
 * What the checker cannot see through is not guessed at. `any` and `unknown`
 * (and an unresolved import, which the checker reads as `any`) are
 * `undefined`; so is a type parameter or any other deferred type whose
 * constraint says nothing, because `TError` may be instantiated with a
 * function. A constraint that does say -- `T extends string` -- is read.
 */
function callableType(ts: typeof TS, checker: TS.TypeChecker, type: TS.Type, depth = 0): boolean | undefined {
  if (depth > 8) return undefined;
  const functionSymbol = checker.resolveName("Function", undefined, ts.SymbolFlags.Type, false);
  const functionType = functionSymbol ? checker.getDeclaredTypeOfSymbol(functionSymbol) : undefined;
  let answer: boolean | undefined = false;
  for (const member of type.isUnion() ? type.types : [type]) {
    let one: boolean | undefined;
    if (member.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) {
      one = undefined;
    } else if (member.flags & ts.TypeFlags.Instantiable) {
      const constraint = checker.getBaseConstraintOfType(member);
      one = constraint && constraint !== member ? callableType(ts, checker, constraint, depth + 1) : undefined;
    } else {
      one = member.getCallSignatures().length > 0 || member.getConstructSignatures().length > 0
        || (functionType !== undefined && checker.isTypeAssignableTo(member, functionType));
    }
    if (one === true) return true;
    if (one === undefined) answer = undefined;
  }
  return answer;
}

/**
 * The smallest node in `sourceFile` whose own range is exactly `[start, end)`,
 * ignoring surrounding trivia -- comments and whitespace are not what the
 * reader pointed at.
 *
 * Descends only into a node that *contains* the target range, so a large file
 * costs one walk down its own nesting rather than a walk of the whole tree.
 */
function findNodeAt(ts: typeof TS, sourceFile: TS.SourceFile, start: number, end: number): TS.Node | undefined {
  let found: TS.Node | undefined;
  const visit = (node: TS.Node): void => {
    const nodeStart = node.getStart(sourceFile);
    const nodeEnd = node.getEnd();
    if (nodeStart > start || nodeEnd < end) return;
    if (nodeStart === start && nodeEnd === end) found = node;
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

/**
 * Whether a declaring file lives outside `tree` -- a language builtin
 * (`node_modules/typescript`'s own lib files) or a package's own declaration
 * file. Checked by path rather than by name: `Assertion` from `vitest` and a
 * repository's own `Assertion` class print identically, and only where they
 * are actually declared tells the two apart.
 *
 * Exported so the live referees (`src/engine/referee.ts`,
 * `scripts/check-drift.mjs`) and a measurement (`measure-closed-bodies.mts`)
 * ask the same question the same way rather than keeping copies of it that
 * could drift apart.
 */
export function isOutsideTree(declaringFile: string, tree: string): boolean {
  if (declaringFile.includes(`${path.sep}node_modules${path.sep}`)) return true;
  const rel = path.relative(tree, declaringFile);
  return rel.startsWith("..") || path.isAbsolute(rel);
}

/**
 * A compiler's absolute path as a repo-relative one, or `undefined` when it is
 * outside the repository (#393).
 *
 * Checked against the root as given and as the filesystem resolves it,
 * because a compiler that follows symlinks names the real path: a workspace
 * package linked into `node_modules` resolves to its home under the real
 * root, and on macOS a root under `/var` or `/tmp` is really under
 * `/private`. Read against the root as given, every one of those is outside,
 * and an import into the tree would read as a library's. `outside` is the
 * language's own test -- Rust's also puts `target/` outside.
 */
export function relativeInTree(
  file: string,
  root: string,
  outside: (file: string, tree: string) => boolean = isOutsideTree,
): string | undefined {
  if (!outside(file, root)) return path.relative(root, file);
  const real = realRoot(root);
  return real !== undefined && real !== root && !outside(file, real) ? path.relative(real, file) : undefined;
}

const realRoots = new Map<string, string | undefined>();
function realRoot(root: string): string | undefined {
  if (!realRoots.has(root)) {
    let real: string | undefined;
    try { real = realpathSync(root); } catch { real = undefined; }
    realRoots.set(root, real);
  }
  return realRoots.get(root);
}

/**
 * `TsTypeAnswer` narrowed into the three shapes `CallSide.resolveReceiver`
 * may answer with (`src/engine/calls.ts`'s `ReceiverResolution`), without
 * this file importing that type: the compiler-facing half stays free of the
 * checking half, and a caller between them (`referee.ts`, `check-drift.mjs`)
 * gets a plain object shaped to match it structurally.
 *
 * `undefined` for the same three reasons `typeAt` itself is silent on a
 * position, plus a type the compiler could print but call neither concrete
 * nor placeable (`any`, `unknown`, an error type) -- a resolver saying
 * "I don't know" here is the honest answer, not a refusal to compute one.
 */
export function receiverResolutionFrom(
  answer: TsTypeAnswer | undefined,
  tree: string,
): { kind: "type"; name: string } | { kind: "declared"; file: string; concrete: boolean } | { kind: "external" } | undefined {
  if (!answer || answer.head === "any" || answer.head === "unknown" || /error/i.test(answer.head)) {
    return undefined;
  }
  if (answer.declaringFile) {
    if (isOutsideTree(answer.declaringFile, tree)) return { kind: "external" };
    return { kind: "declared", file: path.relative(tree, answer.declaringFile), concrete: answer.concrete };
  }
  return { kind: "type", name: answer.head };
}

/**
 * Each program the referee would build for `root`, one per `tsconfig.json`
 * (see `createTsReferee`), handed to `visit` one at a time so only one is
 * held. For a measurement that reads a tree with the compiler's own API and
 * must see the files grouped as the checker's referee sees them
 * (`measure:handed-on`). A program that will not build is skipped.
 */
export function eachTsProgram(
  root: string,
  visit: (program: TS.Program, checker: TS.TypeChecker, ts: typeof TS) => void,
): void {
  const ts = typescriptModule();
  if (!ts) return;
  const findConfig = configFinder(ts);
  const filesByConfig = new Map<string, string[]>();
  for (const file of sourceFiles(root)) {
    const config = findConfig(file) ?? "";
    filesByConfig.set(config, [...(filesByConfig.get(config) ?? []), file]);
  }
  for (const [config, files] of filesByConfig) {
    let program: TS.Program;
    try { program = programFrom(ts, config || undefined, files); } catch { continue; }
    visit(program, program.getTypeChecker(), ts);
  }
}
