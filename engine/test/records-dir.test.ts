import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ensureRecordsDir } from "../src/records.ts";

let project: string;

const ignoreFile = (): string => join(project, ".isengard/.gitignore");

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), "isengard-records-dir-"));
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

it("creates an ignore file that hides everything in the records folder", () => {
  expect(ensureRecordsDir(project)).toBe(join(project, ".isengard"));
  expect(readFileSync(ignoreFile(), "utf8")).toBe("*\n");
});

it("keeps an ignore file that is already there", () => {
  mkdirSync(join(project, ".isengard"));
  writeFileSync(ignoreFile(), "runs.jsonl\nstatus.json\n");
  ensureRecordsDir(project);
  expect(readFileSync(ignoreFile(), "utf8")).toBe("runs.jsonl\nstatus.json\n");
});
