/**
 * An escape that cannot hide an import no longer stops an import arrow being
 * called wrong (#366, section 4).
 *
 * A Rust file with a macro at item level, or a TypeScript file with an
 * `import(...)`, was treated as possibly importing anything, so no arrow
 * touching it could ever be called wrong. Most of them cannot hide an import:
 *
 * - a macro inside an `impl` or `trait` body expands to associated items, and
 *   an associated item is never a `use`, a `mod` or an `extern crate` -- the
 *   same footing as a macro inside a function, which never blinded;
 * - a `macro_rules!` defined in the same file is read where it is defined, so
 *   unless its body writes `use`/`mod`/`extern` or builds a path out of an
 *   argument, expanding it names nothing the reader has not seen;
 * - `compile_error!`, `assert!` and the rest of std's expression macros expand
 *   to no item;
 * - `import('class-validator')` loads a package outside the repository, which
 *   cannot be the file an arrow here points at.
 *
 * 8 wrong arrows on the planted bench stayed quiet behind these. A macro from
 * another crate at item level, an `import()` whose name is computed, and a lazy
 * `import()` of a file in this repository still blind.
 */
import { beforeAll, describe, expect, it } from "vitest";

import type { Workspace } from "../src/engine/drift";
import { checkNeeds } from "../src/engine/needs";
import { initEngine } from "../src/engine/parse";

beforeAll(async () => {
  await initEngine();
}, 60_000);

function treeWorkspace(files: Record<string, string>): Workspace {
  const norm = (target: string) => {
    const trimmed = target.replace(/^\.\//, "");
    return trimmed === "" || trimmed === "." ? "." : trimmed;
  };
  return {
    resolve: (relative) => (relative.startsWith("../") ? undefined : norm(relative)),
    stat: (target) => {
      const at = norm(target);
      if (at === ".") return "directory";
      if (files[at] !== undefined) return "file";
      return Object.keys(files).some((file) => file.startsWith(`${at}/`)) ? "directory" : "missing";
    },
    read: (target) => files[norm(target)] ?? "",
    list: (target) => {
      const at = norm(target);
      const prefix = at === "." ? "" : `${at}/`;
      const names = new Set<string>();
      for (const file of Object.keys(files)) {
        if (file.startsWith(prefix)) names.add(file.slice(prefix.length).split("/")[0]!);
      }
      return [...names];
    },
  };
}

/**
 * `a.rs` imports `b.rs` and carries `extra`; the arrow `b.rs -> a.rs` is drawn
 * backwards, and says so only when neither file can hide an import.
 */
function backwardsVerdict(extra: string): string {
  const workspace = treeWorkspace({
    "Cargo.toml": '[package]\nname = "demo"\nversion = "0.1.0"\n',
    "src/lib.rs": "mod a;\nmod b;\n",
    "src/a.rs": `use crate::b::B;\npub struct A(B);\n${extra}`,
    "src/b.rs": "pub struct B;\n",
  });
  const verdict = checkNeeds("src/b.rs", "src/a.rs", workspace);
  return verdict.verdict === "withheld" ? `withheld ${verdict.why}` : verdict.verdict;
}

describe("a Rust macro that cannot hide an import", () => {
  it("a macro from another crate inside an impl body", () => {
    // serde_json's number.rs: `forward_to_deserialize_any!` in `impl Deserializer`.
    expect(backwardsVerdict(
      "impl A {\n    serde::forward_to_deserialize_any! { bool i8 }\n}\n",
    )).toBe("backwards");
  });

  it("a macro inside a trait body", () => {
    expect(backwardsVerdict("pub trait T {\n    other::declare_methods!();\n}\n")).toBe("backwards");
  });

  it("a macro_rules! defined in the file, invoked at file level", () => {
    // serde_json's value/from.rs: `from_integer!` building `impl From<..>`s.
    expect(backwardsVerdict(
      "macro_rules! from_integer {\n"
      + "    ($($ty:ident)*) => {\n"
      + "        $(impl From<$ty> for A { fn from(n: $ty) -> Self { A(crate::b::B) } })*\n"
      + "    };\n"
      + "}\n"
      + "from_integer! { i8 i16 }\n",
    )).toBe("backwards");
  });

  it("a test macro defined and invoked inside mod tests", () => {
    // ripgrep's ignore/src/types.rs: `matched!` generating one #[test] each.
    expect(backwardsVerdict(
      "#[cfg(test)]\nmod tests {\n"
      + "    macro_rules! matched {\n"
      + "        ($name:ident, $want:expr) => {\n"
      + "            #[test]\n            fn $name() { assert_eq!($want, true); matched!(@inner); }\n"
      + "        };\n"
      + "        (@inner) => {};\n"
      + "    }\n"
      + "    matched!(one, true);\n"
      + "}\n",
    )).toBe("backwards");
  });

  it("compile_error! at file level", () => {
    // anyhow's lib.rs, behind a #[cfg].
    expect(backwardsVerdict('#[cfg(all())]\ncompile_error!("no");\n')).toBe("backwards");
  });
});

/**
 * The same backwards arrow, read once with no compiler and once with one that
 * places none of the imports the text could not (missed map 2026-11c, pattern 6).
 */
function backwardsBothWays(extra: string): string[] {
  const workspace = treeWorkspace({
    "Cargo.toml": '[package]\nname = "demo"\nversion = "0.1.0"\n',
    "src/lib.rs": "mod a;\nmod b;\n",
    "src/a.rs": `use crate::b::B;\npub struct A(B);\n${extra}`,
    "src/b.rs": "pub struct B;\n",
  });
  return [undefined, () => undefined].map((place) => {
    const verdict = checkNeeds("src/b.rs", "src/a.rs", workspace, new Map(), undefined, place);
    return verdict.verdict === "withheld" ? `withheld ${verdict.why}` : verdict.verdict;
  });
}

describe("a standard-library macro that pastes data, not code", () => {
  /*
   * `thread_local!` declares statics out of what is written inside it, and
   * `include_str!` / `include_bytes!` paste a file in as a string or bytes,
   * never as code. Each was read as "may import anything", so rayon's
   * `registry.rs` and bat's `completions.rs` could never have an import arrow
   * called wrong (3 wrong arrows on holdout-b).
   */
  it("thread_local! at file level", () => {
    // rayon's registry.rs
    expect(backwardsBothWays(
      "thread_local! {\n    static STATE: std::cell::Cell<u8> = const { std::cell::Cell::new(0) };\n}\n",
    )).toEqual(["backwards", "backwards"]);
  });

  it("include_str! of a generated file in a const", () => {
    // bat's completions.rs
    expect(backwardsBothWays('pub const BASH: &str = include_str!(env!("GENERATED_BASH"));\n'))
      .toEqual(["backwards", "backwards"]);
  });

  it("include_bytes! in a static", () => {
    expect(backwardsBothWays('pub static LOGO: &[u8] = include_bytes!("logo.png");\n'))
      .toEqual(["backwards", "backwards"]);
  });

  it("but a library's macro beside them still blinds", () => {
    // The same file with `cfg_if!` as well: that one may expand to a `use`.
    expect(backwardsBothWays(
      "thread_local! {\n    static STATE: std::cell::Cell<u8> = const { std::cell::Cell::new(0) };\n}\n"
      + "cfg_if::cfg_if! {\n    if #[cfg(unix)] { use crate::b::B as C; }\n}\n",
    )).toEqual(["withheld dynamic", "withheld dynamic"]);
  });
});

describe("a Rust macro that still could", () => {
  it("a macro from another crate at file level", () => {
    expect(backwardsVerdict("cfg_if::cfg_if! {\n    if #[cfg(unix)] { use crate::b::B as C; }\n}\n"))
      .toBe("withheld dynamic");
  });

  it("a macro_rules! whose body writes a use", () => {
    expect(backwardsVerdict(
      "macro_rules! bring {\n    ($p:path) => { use $p; };\n}\nbring!(std::fmt);\n",
    )).toBe("withheld dynamic");
  });

  it("a macro_rules! whose body writes a mod", () => {
    expect(backwardsVerdict(
      "macro_rules! declare {\n    ($m:ident) => { mod $m; };\n}\ndeclare!(c);\n",
    )).toBe("withheld dynamic");
  });

  it("a macro_rules! whose body builds a path from an argument", () => {
    expect(backwardsVerdict(
      "macro_rules! call {\n    ($m:ident) => { pub fn go() { $m::run() } };\n}\ncall!(c);\n",
    )).toBe("withheld dynamic");
  });

  it("a macro_rules! that invokes a macro from elsewhere", () => {
    expect(backwardsVerdict(
      "macro_rules! wrap {\n    () => { lazy_static::lazy_static! { static ref X: u8 = 1; } };\n}\nwrap!();\n",
    )).toBe("withheld dynamic");
  });

  it("a macro_rules! defined in another file", () => {
    expect(backwardsVerdict("elsewhere!();\n")).toBe("withheld dynamic");
  });
});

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

/** `a.ts` imports `b.ts` and carries `extra`; the arrow `b.ts -> a.ts` is drawn backwards. */
function tsVerdict(extra: string): string {
  const workspace = fakeWorkspace({
    "a.ts": `import { b } from "./b";\nexport const a = b;\n${extra}`,
    "b.ts": "export const b = 1;\n",
  });
  const verdict = checkNeeds("b.ts", "a.ts", workspace);
  return verdict.verdict === "withheld" ? `withheld ${verdict.why}` : verdict.verdict;
}

describe("a TypeScript import() that names its module", () => {
  it("a package named in a string", () => {
    // nest's validation.pipe.ts: `() => import('class-validator')`.
    expect(tsVerdict("export const load = () => import('class-validator');\n")).toBe("backwards");
  });

  it("a package named in a template with nothing interpolated", () => {
    expect(tsVerdict("export const load = () => import(`class-transformer`);\n")).toBe("backwards");
  });

  it("still blinds on a file in this repository, loaded lazily", () => {
    /*
     * A lazy import inside the repo is how a file hands itself to the one it
     * loads, which then calls back: `font.ts` loads `layout.ts` and registers
     * its measurer there. The import is read; the call back the other way is
     * not, so the file stays one that cannot support an absence.
     */
    expect(tsVerdict("export const load = () => import(\"./b\");\n")).toBe("withheld dynamic");
  });

  it("still blinds when the name is computed", () => {
    expect(tsVerdict("export const load = (name: string) => import(name);\n")).toBe("withheld dynamic");
  });

  it("still blinds on a relative file the reader cannot find", () => {
    expect(tsVerdict("export const load = () => import(\"./missing\");\n")).toBe("withheld dynamic");
  });

  it("still blinds when a template interpolates", () => {
    expect(tsVerdict("export const load = (name: string) => import(`./${name}`);\n")).toBe("withheld dynamic");
  });
});

describe("a JSON file", () => {
  /*
   * A JSON file is data and imports nothing. It was refused as a file no
   * licence covers, so an arrow onto one could not be confirmed even where
   * the tail imports it on its first line.
   */
  const files = {
    "src/a.ts": "import pkg from \"./pkg.json\";\nimport { c } from \"./c\";\nexport const a = c + pkg.version;\n",
    "src/c.ts": "export const c = 1;\n",
    "src/pkg.json": "{ \"version\": \"1\" }\n",
  };
  const verdicts = (from: string, to: string) => [undefined, () => undefined].map((place) => {
    const verdict = checkNeeds(from, to, fakeWorkspace(files), new Map(), undefined, place);
    return verdict.verdict === "withheld" ? `withheld ${verdict.why}` : verdict.verdict;
  });

  it("is needed by the file that imports it", () => {
    expect(verdicts("src/a.ts", "src/pkg.json")).toEqual(["confirmed", "confirmed"]);
  });

  it("is not called wrong for a file that does not import it", () => {
    for (const verdict of verdicts("src/c.ts", "src/pkg.json")) {
      expect(["backwards", "refuted", "indirect"]).not.toContain(verdict);
    }
  });

  it("needing a file is not called wrong: a JSON file has no imports to be wrong about", () => {
    for (const verdict of verdicts("src/pkg.json", "src/a.ts")) {
      expect(["backwards", "refuted", "indirect"]).not.toContain(verdict);
    }
  });
});
