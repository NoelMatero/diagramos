/**
 * "`run` makes a `Widget`", in Python, read by name (batch 8).
 *
 * A call makes a Widget only when what it calls is the class Widget, or a
 * class deriving from it. Code reaches a class in three ways: by a name bound
 * to it, through a value the class was put into somewhere, or as the class of
 * something it already holds (`type(o)`, `o.__class__`, `cls`, a module's
 * names looked up by a string). So a body that writes none of those makes no
 * Widget, whatever the call reading could not place -- `self.store.load()`
 * on a value nobody typed, a method a subclass overrides, `getattr(self,
 * name)()` -- because none of those calls can be the class.
 *
 * Before, each such call kept the arrow "not sure": pip's `run -> Resolver`
 * (the method calls `self.make_resolver(..)`, a factory), trio's `ParkingLot
 * -> Semaphore`, poetry's `Executor -> Installer`.
 *
 * Each wrong arrow has correct twins that must not go red: the class kept in
 * a table, a subclass kept or named, `type(x)()`, a module looked up by name,
 * a callable handed in, a class tail with a base of this repository, a
 * decorator here that names the class.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { initEngine } from "../src/engine/parse";
import { dropRepo, scratchRepo, verdicts } from "./helpers/arrow-probe";
import { installExcalifontMeasurer } from "./helpers/excalifont";

installExcalifontMeasurer();
beforeAll(async () => { await initEngine(); }, 60_000);

let repo: string | undefined;
afterEach(() => { if (repo) dropRepo(repo); repo = undefined; });

type Case = {
  name: string; want: "red" | "not-red"; from: string; to: string; word?: "builds" | "calls";
  files: Record<string, string>;
};

/** One repository per case, every case's verdict in order. */
async function run(cases: Case[], compiler: boolean): Promise<string[]> {
  const out: string[] = [];
  for (const one of cases) {
    repo = scratchRepo(one.files);
    const { each } = await verdicts(repo, [[one.from, one.to, one.word ?? "builds"]], { compiler });
    out.push(`${one.name} => ${each[0]!.reds.length > 0 ? "red" : "not-red"}`);
    dropRepo(repo);
    repo = undefined;
  }
  return out;
}
const wanted = (cases: Case[]) => cases.map((one) => `${one.name} => ${one.want}`);

const WIDGET = "class Widget:\n    def __init__(self, x=0):\n        self.x = x\n\n    def go(self):\n        return self.x\n";
const base = (extra: Record<string, string>) => ({ "pkg/__init__.py": "", "pkg/widget.py": WIDGET, ...extra });

/** A routine whose one call no reader can place: a method on a value nobody typed. */
const UNPLACED = "def run(store):\n    return store.load()\n";
/** A class that dispatches to its own methods by a name built at run time (poetry's Executor). */
const DISPATCHER = "class Executor:\n    def execute(self, kind):\n        return getattr(self, f\"_do_{kind}\")()\n\n"
  + "    def _do_install(self):\n        return 1\n";

const CASES: Case[] = [
  { name: "wrong: the one call is on a value nobody typed", want: "red", from: "pkg/run.py#run", to: "pkg/widget.py#Widget",
    files: base({ "pkg/run.py": UNPLACED }) },
  { name: "wrong: a class dispatching to its own methods with getattr(self, ..)", want: "red", from: "pkg/run.py#Executor", to: "pkg/widget.py#Widget",
    files: base({ "pkg/run.py": DISPATCHER }) },
  { name: "wrong: the class is kept only in a test", want: "red", from: "pkg/run.py#run", to: "pkg/widget.py#Widget",
    files: base({ "pkg/run.py": UNPLACED, "tests/test_kinds.py": "from pkg.widget import Widget\n\nKINDS = {'w': Widget}\n" }) },
  { name: "wrong: a class decorated by a decorator of this repository that names no Widget", want: "red", from: "pkg/run.py#Lot", to: "pkg/widget.py#Widget",
    files: base({
      "pkg/util.py": "def final(cls):\n    cls.__final__ = True\n    return cls\n",
      "pkg/run.py": "from .util import final\n\n\n@final\nclass Lot:\n    def park(self, store):\n        return store.load()\n",
    }) },
  { name: "wrong (@calls into the class): it neither makes one nor calls what it declares", want: "red", word: "calls", from: "pkg/run.py#run", to: "pkg/widget.py#Widget",
    files: base({ "pkg/run.py": "def run(store):\n    return store.fetch_all()\n" }) },

  { name: "correct: the class is kept in a table", want: "not-red", from: "pkg/run.py#run", to: "pkg/widget.py#Widget",
    files: base({ "pkg/run.py": UNPLACED, "pkg/kinds.py": "from .widget import Widget\n\nKINDS = {'w': Widget}\n" }) },
  { name: "correct: the class is put in an attribute elsewhere", want: "not-red", from: "pkg/run.py#run", to: "pkg/widget.py#Widget",
    files: base({ "pkg/run.py": UNPLACED, "pkg/setup.py": "from .widget import Widget\n\n\ndef setup(store):\n    store.load = Widget\n" }) },
  { name: "correct: a subclass is kept in a table", want: "not-red", from: "pkg/run.py#run", to: "pkg/widget.py#Widget",
    files: base({ "pkg/run.py": UNPLACED,
      "pkg/sub.py": "from .widget import Widget\n\n\nclass Big(Widget):\n    pass\n\n\nKINDS = [Big]\n" }) },
  { name: "correct: a subclass is named in the body", want: "not-red", from: "pkg/run.py#run", to: "pkg/widget.py#Widget",
    files: base({ "pkg/sub.py": "from .widget import Widget\n\n\nclass Big(Widget):\n    pass\n",
      "pkg/run.py": "from . import sub\n\n\ndef run(store):\n    store.load()\n    return sub.Big()\n" }) },
  { name: "correct: type(x)() makes whatever x is", want: "not-red", from: "pkg/run.py#run", to: "pkg/widget.py#Widget",
    files: base({ "pkg/run.py": "def run(store):\n    store.load()\n    return type(store.current)()\n" }) },
  { name: "correct: x.__class__() makes whatever x is", want: "not-red", from: "pkg/run.py#run", to: "pkg/widget.py#Widget",
    files: base({ "pkg/run.py": "def run(store):\n    store.load()\n    return store.current.__class__()\n" }) },
  { name: "correct: cls() in a classmethod of another class may be a subclass's", want: "not-red", from: "pkg/run.py#make", to: "pkg/widget.py#Widget",
    files: base({ "pkg/run.py": "class Maker:\n    @classmethod\n    def make(klass_, store):\n        store.load()\n        return klass_()\n" }) },
  { name: "correct: a module's class looked up by name", want: "not-red", from: "pkg/run.py#run", to: "pkg/widget.py#Widget",
    files: base({ "pkg/run.py": "from . import widget\n\n\ndef run(store, kind):\n    store.load()\n    return getattr(widget, kind)()\n" }) },
  { name: "correct: a module's names looked up by a string", want: "not-red", from: "pkg/run.py#run", to: "pkg/widget.py#Widget",
    files: base({ "pkg/run.py": "def run(store, kind):\n    store.load()\n    return globals()[kind]()\n" }) },
  { name: "correct: a callable handed in", want: "not-red", from: "pkg/run.py#run", to: "pkg/widget.py#Widget",
    files: base({ "pkg/run.py": "def run(store, factory):\n    store.load()\n    return factory()\n" }) },
  { name: "correct: a callable held in a local", want: "not-red", from: "pkg/run.py#run", to: "pkg/widget.py#Widget",
    files: base({ "pkg/run.py": "def run(store):\n    make = store.maker\n    return make()\n" }) },
  { name: "correct: a module-level name set to a value", want: "not-red", from: "pkg/run.py#run", to: "pkg/widget.py#Widget",
    files: base({ "pkg/run.py": "from .pick import pick\n\nMaker = pick()\n\n\ndef run(store):\n    store.load()\n    return Maker()\n",
      "pkg/pick.py": "def pick():\n    return object\n" }) },
  { name: "correct: a class tail with a base of this repository, whose code it runs", want: "not-red", from: "pkg/run.py#Lot", to: "pkg/widget.py#Widget",
    files: base({ "pkg/basic.py": "class Basic:\n    def park(self, store):\n        return store.load()\n",
      "pkg/run.py": "from .basic import Basic\n\n\nclass Lot(Basic):\n    def wait(self, store):\n        return store.load()\n" }) },
  { name: "correct: a decorator of this repository whose file names the class", want: "not-red", from: "pkg/run.py#Lot", to: "pkg/widget.py#Widget",
    files: base({
      "pkg/util.py": "from .widget import Widget\n\n\ndef with_widget(cls):\n    cls.made = Widget()\n    return cls\n",
      "pkg/run.py": "from .util import with_widget\n\n\n@with_widget\nclass Lot:\n    def park(self, store):\n        return store.load()\n",
    }) },
];

describe("Python: a call makes a class only through a name bound to it, a value it was put in, or the class of an object", () => {
  it("with no compiler", async () => {
    expect(await run(CASES, false)).toEqual(wanted(CASES));
  }, 180_000);
  it("with the compilers", async () => {
    expect(await run(CASES, true)).toEqual(wanted(CASES));
  }, 600_000);
});
