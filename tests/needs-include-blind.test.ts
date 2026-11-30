/**
 * A Rust file that pastes in code the reader cannot read no longer gets an
 * import arrow called wrong.
 *
 * `include!(concat!(env!("OUT_DIR"), "/generated.rs"))` pastes in a file the
 * build script writes: it is not in the repository, and its `use` lines are
 * the including file's own. The reader took the first string inside the
 * macro -- `"OUT_DIR"` -- as the file name, found no such file, and went on
 * as if the file's imports were all written in it. So an arrow from that file
 * to one it imports only through the generated code was called "drawn the
 * wrong way round" or "imports nothing there", on correct code.
 *
 * The same holds for an `include!` of a file that is not in the tree. An
 * `include!` of a file that is there is read (#389), and `include_str!` /
 * `include_bytes!` paste text, never code: those still answer.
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
 * `b.rs` imports `a.rs`; `a.rs` carries `pasted`, which may import `b.rs`.
 * The arrow is `a.rs -> b.rs`: true if the pasted code imports `b`.
 */
function verdictWith(pasted: string, extra: Record<string, string> = {}): string {
  const workspace = treeWorkspace({
    "Cargo.toml": '[package]\nname = "demo"\nversion = "0.1.0"\n',
    "src/lib.rs": "mod a;\nmod b;\n",
    "src/a.rs": `pub struct A;\n${pasted}`,
    "src/b.rs": "use crate::a::A;\npub struct B(A);\n",
    ...extra,
  });
  const verdict = checkNeeds("src/a.rs", "src/b.rs", workspace);
  return verdict.verdict === "withheld" ? `withheld ${verdict.why}` : verdict.verdict;
}

describe("an include! of code the reader cannot read makes the file's imports unknown", () => {
  it("a build script's output, named through concat! and env!", () => {
    expect(verdictWith('include!(concat!(env!("OUT_DIR"), "/generated.rs"));\n')).toMatch(/^withheld/);
  });

  it("a build script's output inside a module block", () => {
    expect(verdictWith('pub mod gen {\n    include!(concat!(env!("OUT_DIR"), "/gen.rs"));\n}\n')).toMatch(/^withheld/);
  });

  it("a literal file that is not in the tree", () => {
    expect(verdictWith('include!("generated.rs");\n')).toMatch(/^withheld/);
  });
});

describe("what still answers", () => {
  it("an include! of a file that is there, which imports nothing", () => {
    expect(verdictWith('include!("gen_body.rs");\n', { "src/gen_body.rs": "pub fn go() {}\n" })).toBe("backwards");
  });

  it("an include! of a file that is there and imports the head, which confirms", () => {
    expect(verdictWith('include!("gen_body.rs");\n', { "src/gen_body.rs": "use crate::b::B;\npub fn go(_: B) {}\n" }))
      .toBe("confirmed");
  });

  it("include_str! of a build script's output, which is text and never code", () => {
    expect(verdictWith('pub const DOC: &str = include_str!(concat!(env!("OUT_DIR"), "/doc.txt"));\n')).toBe("backwards");
  });

  it("no include at all", () => {
    expect(verdictWith("")).toBe("backwards");
  });
});
