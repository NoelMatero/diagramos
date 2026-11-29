/**
 * Only a type has fields, a base list or members (missed map 2026-11c, pattern 2).
 *
 * "shouldNotify holds Query", where `shouldNotify` is a function, cannot be
 * true: a function has no fields to hold anything in. Nor can "queueJob
 * accesses queue" where `queue` is an array: an array is one value, not a
 * type with members to read. The kind check only asked "does it have fields /
 * a base list", which the text often cannot say of a value or a local arrow
 * function, so these arrows came back "not sure" with no reason anybody could
 * act on. 11 wrong arrows on the study sets had this shape (TanStack-query,
 * nest, vue, clap, zod, zx, elysia, trio).
 *
 * Now, for these three words only, the text reading the end as "not a type"
 * decides: the start of `@holds` and `@conforms`, the end of `@accesses`.
 *
 * What must stay quiet: a class or an interface at the same end, and -- the
 * one false red the full suite found in the prototype -- a value typed as an
 * interface at the start of `@conforms`. `const circle: Shape = {...}` does
 * conform to `Shape` (#373's probe "TS object typed as interface", and
 * TypeScript's structural typing), so a value there stays "not sure"; only a
 * function there is called wrong.
 *
 * Each case runs with no compiler and with one: TypeScript with its real
 * compiler, Python and Rust with a compiler that answers nothing (the
 * in-process referee answers for TypeScript only).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { emptyBoard, type BoardFile } from "../src/engine/board-file";
import { createDiagram } from "../src/engine/diagram";
import {
  ACCUSING_EDGE_KINDS, checkDrift, createWorkspace, type ClosedBodyReferee, type Workspace,
} from "../src/engine/drift";
import { initEngine } from "../src/engine/parse";
import type { ArrowClaim } from "../src/engine/claim";
import { createClosedBodyReferee } from "../src/engine/referee";
import { installExcalifontMeasurer } from "./helpers/excalifont";

installExcalifontMeasurer();

function fakeWorkspace(files: Record<string, string>): Workspace {
  return {
    resolve: (relative) => (relative.startsWith("../") ? undefined : relative),
    stat: (target) => {
      if (files[target] !== undefined) return "file";
      return Object.keys(files).some((file) => file.startsWith(`${target}/`)) ? "directory" : "missing";
    },
    read: (target) => files[target] ?? "",
    list: () => [],
  };
}

/** A compiler that is running and can settle nothing. */
const SILENT: ClosedBodyReferee = { resolveReceiver: () => undefined };

async function boardOf(fromRef: string, toRef: string, claim: ArrowClaim): Promise<BoardFile> {
  const { board } = await createDiagram(emptyBoard(), {
    name: "arch",
    nodes: [
      { id: "tail", label: fromRef.split("#")[1] ?? fromRef, ref: fromRef },
      { id: "head", label: toRef.split("#")[1] ?? toRef, ref: toRef },
    ],
    edges: [{ from: "tail", to: "head", claim }],
  });
  return board;
}

/* tRPC/TanStack/nest/vue/zx/elysia, one file. */
const TS_FILE = "src/scheduler.ts";
const TS_SOURCE = [
  "export interface Job { id: number }",
  "export interface Snapshot { id: number }",
  "export interface Adapter {",
  "  name: string",
  "  run(): void",
  "}",
  "",
  "export class Query { state = 0 }",
  "",
  "export class Observer {",
  "  query: Query | undefined",
  "  update(): void {",
  "    const shouldNotify = (): boolean => this.query !== undefined",
  "    shouldNotify()",
  "  }",
  "}",
  "",
  "export type Callback = () => Snapshot",
  "",
  "export function run(): Snapshot {",
  "  const cb: Callback = () => ({ id: 1 })",
  "  return cb()",
  "}",
  "",
  "const queue: Job[] = []",
  "",
  "export function queueJob(job: Job): number {",
  "  queue.push(job)",
  "  return job.id",
  "}",
  "",
  "export const BunAdapter: Adapter = { name: 'bun', run() {} }",
  "",
].join("\n");

/* trio's `Runner.runq`: an attribute set in `__init__`. */
const PY_FILE = "src/run.py";
const PY_SOURCE = [
  "import collections",
  "",
  "",
  "class Clock:",
  "    queue: collections.deque[int] = collections.deque()",
  "",
  "",
  "def tick(clock: Clock) -> None:",
  "    clock.queue.append(1)",
  "",
  "",
  "class Runner:",
  "    def __init__(self) -> None:",
  "        self.runq = []",
  "",
  "",
  "def unrolled_run(runner: Runner) -> None:",
  "    runner.runq.append(1)",
  "",
].join("\n");

/* A Rust constant read by a method. */
const RS_FILE = "src/lib.rs";
const RS_SOURCE = [
  "pub const LIMIT: usize = 3;",
  "",
  "pub struct Keys {",
  "    pub keys: Vec<usize>,",
  "}",
  "",
  "impl Keys {",
  "    pub fn build(&mut self) {",
  "        self.keys.truncate(LIMIT);",
  "    }",
  "}",
  "",
].join("\n");

const FILES: Record<string, string> = {
  [TS_FILE]: TS_SOURCE,
  [PY_FILE]: PY_SOURCE,
  [RS_FILE]: RS_SOURCE,
};

let repo: string;
let tsCompiler: ClosedBodyReferee | undefined;

beforeAll(async () => {
  await initEngine();
  // Outside the worktree: a scratch source file inside one is read by the dependency tests.
  repo = mkdtempSync(path.join(tmpdir(), "type-ends-"));
  writeFileSync(path.join(repo, "tsconfig.json"), JSON.stringify({
    compilerOptions: { target: "ES2022", module: "ESNext", moduleResolution: "bundler", strict: true, types: [] },
  }));
  for (const [file, contents] of Object.entries(FILES)) {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), contents);
  }
  tsCompiler = createClosedBodyReferee(repo);
}, 60_000);

afterAll(() => {
  rmSync(repo, { recursive: true, force: true });
});

type Arm = "no compiler" | "a compiler";
const ARMS: Arm[] = ["no compiler", "a compiler"];

async function check(from: string, to: string, claim: ArrowClaim, arm: Arm) {
  const board = await boardOf(from, to, claim);
  const ts = from.startsWith("src/scheduler.ts");
  const report = arm === "no compiler"
    ? checkDrift(board, fakeWorkspace(FILES), { edges: true })
    : ts
      ? checkDrift(board, createWorkspace(repo), { edges: true, closedBodyReferee: tsCompiler! })
      : checkDrift(board, fakeWorkspace(FILES), { edges: true, closedBodyReferee: SILENT });
  return {
    red: report.edges.find((edge) => (ACCUSING_EDGE_KINDS as readonly string[]).includes(edge.kind)),
    wrongKind: report.edges.find((edge) => edge.kind === "end-lacks-part"),
  };
}

describe("the TypeScript compiler is there for the compiler arm", () => {
  it("builds a referee for the scratch repository", () => {
    expect(tsCompiler).toBeDefined();
  });
});

/** Wrong arrows: each now red, saying the end is not a type. */
const WRONG: Array<[string, string, string, ArrowClaim, string]> = [
  // TanStack-query `shouldNotifyListeners holds Query`, nest `toClassInstance holds ParseArrayPipeOptions`
  ["a local arrow function holds a class", `${TS_FILE}#shouldNotify`, `${TS_FILE}#Query`, "holds", "shouldNotify"],
  // zx `cb holds Snapshot`: `const cb: PromiseCallback = () => ...`
  ["a local typed as a callback holds an interface", `${TS_FILE}#cb`, `${TS_FILE}#Snapshot`, "holds", "cb"],
  // elysia `BunAdapter holds ElysiaAdapter`
  ["a value typed as an interface holds that interface", `${TS_FILE}#BunAdapter`, `${TS_FILE}#Adapter`, "holds", "BunAdapter"],
  // vue `queueJob accesses queue`, zod `processSchema accesses allProcessors`
  ["a function accesses a module-level array", `${TS_FILE}#queueJob`, `${TS_FILE}#queue`, "accesses", "queue"],
  // trio `unrolled_run accesses Runner.runq`
  ["Python: a function accesses an attribute", `${PY_FILE}#unrolled_run`, `${PY_FILE}#Runner.runq`, "accesses", "runq"],
  // trio's own spelling: `runq: deque[Task] = attrs.Factory(deque)` in the class body
  ["Python: a function accesses a class attribute", `${PY_FILE}#tick`, `${PY_FILE}#Clock.queue`, "accesses", "queue"],
  // clap `_build accesses index`, as a plain constant
  ["Rust: a method accesses a constant", `${RS_FILE}#Keys::build`, `${RS_FILE}#LIMIT`, "accesses", "LIMIT"],
];

describe("an end that is not a type, where the word needs one", () => {
  for (const arm of ARMS) {
    it.each(WRONG)(`is red with ${arm}: %s`, async (_shape, from, to, claim, name) => {
      const { red, wrongKind } = await check(from, to, claim, arm);
      expect(red?.kind).toBe("end-lacks-part");
      expect(wrongKind?.detail).toContain(`${name}`);
      expect(wrongKind?.detail).toContain("is not a type");
    });
  }
});

/** Correct look-alikes: the same words on an end that is a type, and #373's value that conforms. */
const RIGHT: Array<[string, string, string, ArrowClaim]> = [
  ["a class holds the class its field is typed as", `${TS_FILE}#Observer`, `${TS_FILE}#Query`, "holds"],
  ["a function accesses an interface it reads a member of", `${TS_FILE}#queueJob`, `${TS_FILE}#Job`, "accesses"],
  // #373 "TS object typed as interface": structural typing makes it true
  ["a value typed as an interface conforms to it", `${TS_FILE}#BunAdapter`, `${TS_FILE}#Adapter`, "conforms"],
  /*
   * A local arrow function at the start of `@conforms` is wrong, but the text
   * cannot tell it from a value typed as an interface (both read as "not a
   * type", with no signature it can be sure of), so it stays with the value.
   */
  ["a local arrow function at the start of @conforms (read like the value above)", `${TS_FILE}#shouldNotify`, `${TS_FILE}#Adapter`, "conforms"],
  ["Python: a function accesses a class it reads an attribute of", `${PY_FILE}#unrolled_run`, `${PY_FILE}#Runner`, "accesses"],
  ["Python: a function accesses the class whose attribute it reads", `${PY_FILE}#tick`, `${PY_FILE}#Clock`, "accesses"],
  ["Rust: a method accesses the struct it reads a field of", `${RS_FILE}#Keys::build`, `${RS_FILE}#Keys`, "accesses"],
];

describe("the same words on a correct end", () => {
  for (const arm of ARMS) {
    it.each(RIGHT)(`stays not red with ${arm}: %s`, async (_shape, from, to, claim) => {
      const { red } = await check(from, to, claim, arm);
      expect(red).toBeUndefined();
    });
  }
});

/**
 * Arrows the kind check already called wrong keep the sentence they had: a
 * function declaration has no fields and no base list, and saying so is more
 * use to the person fixing it than "is not a type".
 */
const ALREADY: Array<[string, string, string, ArrowClaim, string]> = [
  // django `BaseHandler._middleware_chain holds convert_exception_to_response`, npm-check-updates `run holds initOptions`
  ["a function declaration holds a class", `${TS_FILE}#queueJob`, `${TS_FILE}#Query`, "holds", "has no fields"],
  ["a function declaration conforms to an interface", `${TS_FILE}#queueJob`, `${TS_FILE}#Adapter`, "conforms", "has no base types"],
];

describe("an arrow that was already red", () => {
  for (const arm of ARMS) {
    it.each(ALREADY)(`keeps its sentence with ${arm}: %s`, async (_shape, from, to, claim, words) => {
      const { red, wrongKind } = await check(from, to, claim, arm);
      expect(red?.kind).toBe("end-lacks-part");
      expect(wrongKind?.detail).toContain(words);
    });
  }
});
