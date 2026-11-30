#!/usr/bin/env node
/**
 * Installs the corpus projects' own libraries for the bench (#429).
 *
 *   npm run bench:libraries            # install what is missing or out of date
 *   npm run bench:libraries -- --force # reinstall everything
 *
 * Each Python project gets a venv holding its dependencies at the versions in
 * `bench/libraries/<project>.txt` (never the project itself: pyright reads the
 * project from its clone). TanStack and nestjs each get a checkout of their pin
 * with their packages installed in it: TanStack's with `pnpm install
 * --frozen-lockfile` at the pnpm its `package.json` names, the whole
 * workspace; nestjs's with `npm install` (see `installCommand`).
 * Everything goes into the folder `bench-libraries.ts` names, beside
 * `.corpus` and never in it.
 *
 * With `--set=holdout` it does the same for `bench-holdout/`, and first
 * fetches each holdout clone at the pin `bench-holdout/projects.json` names
 * (the main set's clones come from `measure:licence`). A TypeScript holdout
 * project is installed with the command that file gives it.
 *
 * Needs `uv` and `git` on `PATH`, and the network.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { CORPUS, HOLDOUT_PROJECTS, LIBRARIES, NODE_PROJECTS, PYTHON_PROJECTS, installCommand, installed, type Installed }
  from "./lib/bench-libraries";
import { BENCH_DIR } from "./lib/bench-set";

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const PINS = path.join(REPO, BENCH_DIR, "libraries");
/** One interpreter for all five: django needs 3.12 or newer, and pyright reads the standard library of this one. */
const PYTHON = "3.14";

const force = process.argv.includes("--force");
const run = (command: string, args: string[], cwd?: string) =>
  execFileSync(command, args, { cwd, stdio: ["ignore", "inherit", "inherit"] });

/** The commit each project's answer keys describe. */
function pinOf(project: string): string {
  const listed = HOLDOUT_PROJECTS.find((one) => one.project === project);
  if (listed) return listed.pin.slice(0, 10);
  const dir = path.join(REPO, BENCH_DIR, "boards", project);
  const key = readdirSync(dir).find((file) => file.endsWith(".answers.json"));
  if (!key) throw new Error(`no answer key for ${project}`);
  return (JSON.parse(readFileSync(path.join(dir, key), "utf8")) as { pin: string }).pin;
}

/** One hash over every pin file and every TypeScript project's commit and install command: what `installed.json` is compared by. */
function pinsHash(): string {
  const hash = createHash("sha1");
  for (const project of PYTHON_PROJECTS) hash.update(readFileSync(path.join(PINS, `${project}.txt`)));
  for (const project of NODE_PROJECTS) {
    const pin = pinOf(project);
    const manifest = JSON.parse(execFileSync("git", ["show", `${pin}:package.json`],
      { cwd: path.join(CORPUS, project), encoding: "utf8" })) as { packageManager?: string };
    hash.update(`${project}@${pin} ${JSON.stringify(installCommand(project, manifest.packageManager))}`);
  }
  hash.update(PYTHON);
  return hash.digest("hex").slice(0, 10);
}

/*
 * The holdout's clones, at their pins. Fetched by commit, so the clone is the
 * pin whatever the project's branch has done since; HEAD is left detached on
 * it, which is what the key builder reads the pin from.
 */
for (const { project, repo, pin } of HOLDOUT_PROJECTS) {
  const clone = path.join(CORPUS, project);
  if (existsSync(path.join(clone, ".git"))
    && execFileSync("git", ["rev-parse", "HEAD"], { cwd: clone, encoding: "utf8" }).trim() === pin) continue;
  console.log(`\n${project}: clone of ${pin} at ${clone}`);
  rmSync(clone, { recursive: true, force: true });
  mkdirSync(clone, { recursive: true });
  run("git", ["init", "--quiet"], clone);
  run("git", ["fetch", "--quiet", "--depth", "1", repo, pin], clone);
  run("git", ["checkout", "--quiet", "--detach", "FETCH_HEAD"], clone);
}

const pins = pinsHash();
const was = installed();
if (!force && was?.pins === pins) {
  console.log(`Already installed from pins ${pins} in ${LIBRARIES}. --force reinstalls.`);
  process.exit(0);
}
rmSync(path.join(LIBRARIES, "installed.json"), { force: true });

for (const project of PYTHON_PROJECTS) {
  const venv = path.join(LIBRARIES, "python", project);
  console.log(`\n${project}: venv at ${venv}`);
  run("uv", ["venv", "--quiet", "--clear", "--python", PYTHON, venv]);
  run("uv", ["pip", "install", "--quiet", "--python", path.join(venv, "bin/python"), "--no-deps",
    "-r", path.join(PINS, `${project}.txt`)]);
}

for (const project of NODE_PROJECTS) {
  const pin = pinOf(project);
  const own = path.join(LIBRARIES, "corpus", project);
  const marker = path.join(own, ".bench-install");
  const manager = (at: string) => existsSync(path.join(at, "package.json"))
    ? (JSON.parse(readFileSync(path.join(at, "package.json"), "utf8")) as { packageManager?: string }).packageManager
    : undefined;
  /*
   * A checkout installed at this pin, by this command, is kept: a whole
   * workspace can be an hour over a slow network. One installed by another
   * command -- TanStack's used to be filtered to react-query -- is redone.
   */
  if (!force && existsSync(path.join(own, "node_modules"))
    && execFileSync("git", ["rev-parse", "HEAD"], { cwd: own, encoding: "utf8" }).startsWith(pin)
    && existsSync(marker) && readFileSync(marker, "utf8") === JSON.stringify(installCommand(project, manager(own)))) continue;
  console.log(`\n${project}: checkout of ${pin} at ${own}`);
  rmSync(own, { recursive: true, force: true });
  mkdirSync(path.dirname(own), { recursive: true });
  run("git", ["clone", "--quiet", "--no-checkout", path.join(CORPUS, project), own]);
  run("git", ["checkout", "--quiet", pin], own);
  const command = installCommand(project, manager(own));
  run(command[0]!, command.slice(1), own);
  if (!existsSync(path.join(own, "node_modules"))) throw new Error(`${project}: ${command.join(" ")} left no node_modules`);
  writeFileSync(marker, JSON.stringify(command));
}

const python = execFileSync(path.join(LIBRARIES, "python", PYTHON_PROJECTS[0]!, "bin/python"), ["--version"],
  { encoding: "utf8" }).trim();
const record: Installed = { pins, python, projects: [...PYTHON_PROJECTS, ...NODE_PROJECTS] };
writeFileSync(path.join(LIBRARIES, "installed.json"), `${JSON.stringify(record, null, 2)}\n`);
console.log(`\nInstalled from pins ${pins} (${python}) in ${LIBRARIES}.`);
