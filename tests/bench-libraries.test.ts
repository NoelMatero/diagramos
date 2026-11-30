/**
 * Which corpus checkouts the bench and the compiler-true measurement read with
 * their libraries installed.
 *
 * nestjs had none: its packages import each other by name
 * (`import { ConsoleLogger } from '@nestjs/common'` in core), and on a bare
 * clone that name resolves to nothing, so the compiler could not answer
 * questions about core's classes that a developer's checkout answers. And
 * TanStack was installed for react-query alone, while the measurements read
 * every package in the tree.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

let libraries: string;
let lib: typeof import("../scripts/lib/bench-libraries");

beforeAll(async () => {
  libraries = mkdtempSync(path.join(os.tmpdir(), "bench-libraries-"));
  process.env.BENCH_LIBRARIES = libraries;
  delete process.env.BENCH_SET;
  lib = await import("../scripts/lib/bench-libraries");
});

afterAll(() => {
  delete process.env.BENCH_LIBRARIES;
  rmSync(libraries, { recursive: true, force: true });
});

describe("main set: which TypeScript projects get their libraries", () => {
  it("installs nestjs, with npm, since its lockfile at the pin is behind its package.json", () => {
    expect(lib.NODE_PROJECTS).toContain("nestjs-nest");
    expect(lib.installCommand("nestjs-nest", undefined)).toEqual(
      ["npm", "install", "--ignore-scripts", "--legacy-peer-deps", "--no-audit", "--no-fund"]);
  });

  it("installs TanStack's whole workspace, not only react-query's packages", () => {
    const command = lib.installCommand("TanStack-query", "pnpm@11.9.0");
    expect(command).toEqual(["npx", "--yes", "pnpm@11.9.0", "install", "--frozen-lockfile", "--ignore-scripts"]);
    expect(command).not.toContain("--filter");
  });

  it("reads nestjs from its installed checkout once there is one, and from the bare clone before", () => {
    expect(lib.useLibraries("nestjs-nest")).toBe(path.join(lib.CORPUS, "nestjs-nest"));
    mkdirSync(path.join(libraries, "corpus", "nestjs-nest", "node_modules"), { recursive: true });
    expect(lib.useLibraries("nestjs-nest")).toBe(path.join(libraries, "corpus", "nestjs-nest"));
  });
});
