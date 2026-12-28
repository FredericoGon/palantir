import { describe, expect, it } from "vitest";
import {
  featureDir,
  issuesDir,
  normalizeTicketsDir,
  specPath,
  ticketPath,
} from "../src/core/ticket-paths.ts";

it.each([".scratch", "docs/tickets"])("builds project-relative paths below %s", (ticketsDir) => {
  expect(featureDir(ticketsDir, "csv-export")).toBe(`${ticketsDir}/csv-export`);
  expect(specPath(ticketsDir, "csv-export")).toBe(`${ticketsDir}/csv-export/spec.md`);
  expect(issuesDir(ticketsDir, "csv-export")).toBe(`${ticketsDir}/csv-export/issues`);
  expect(ticketPath(ticketsDir, "csv-export", "01-write-csv.md")).toBe(
    `${ticketsDir}/csv-export/issues/01-write-csv.md`,
  );
});

describe("normalizeTicketsDir", () => {
  it("keeps a plain folder and drops a leading ./ and trailing slashes", () => {
    expect(normalizeTicketsDir("docs/tickets")).toEqual({ dir: "docs/tickets" });
    expect(normalizeTicketsDir("./docs/tickets//")).toEqual({ dir: "docs/tickets" });
  });

  it.each([
    [""],
    ["."],
    ["/abs"],
    ["a/../b"],
    ["a\\b"],
    [".git/x"],
    [".isengard"],
    ["a//b"],
    ["a\u0007b"],
    [undefined],
  ])("refuses %j", (value) => {
    expect(normalizeTicketsDir(value)).toHaveProperty("problem");
  });
});
