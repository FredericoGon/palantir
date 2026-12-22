import { describe, expect, it } from "vitest";
import { commitKeyLine, startsWithKey, unkeyedCommitWarning } from "../src/core/commit-key.ts";

const commit = (sha: string, subject: string, merge = false) => ({ sha, subject, merge });

describe("startsWithKey", () => {
  it("needs the key, a colon and a space at the very start", () => {
    expect(startsWithKey("PRJ-1: Add export", "PRJ-1")).toBe(true);
    expect(startsWithKey("PRJ-1 Add export", "PRJ-1")).toBe(false);
    expect(startsWithKey("Add export PRJ-1: ", "PRJ-1")).toBe(false);
    expect(startsWithKey("prj-1: Add export", "PRJ-1")).toBe(false);
  });
});

describe("commitKeyLine", () => {
  it("asks for the prefix on every commit, retro commits included", () => {
    expect(commitKeyLine("PRJ-1")).toBe(
      "Start every commit message on this branch with `PRJ-1: `, retro commits included.",
    );
  });
});

describe("unkeyedCommitWarning", () => {
  it("names each commit that misses the prefix by short sha and subject, leaving merges and keyed ones out", () => {
    const warning = unkeyedCommitWarning("PRJ-1", "b", [
      commit("a".repeat(40), "PRJ-1: Keyed"),
      commit("b".repeat(40), "Unkeyed one"),
      commit("c".repeat(40), "Merge commit 'x'", true),
      commit("d".repeat(40), "Unkeyed two"),
    ]);
    expect(warning).toContain('On branch b, 2 new commits do not start with "PRJ-1: "');
    expect(warning).toContain(`- ${"b".repeat(12)} Unkeyed one`);
    expect(warning).toContain(`- ${"d".repeat(12)} Unkeyed two`);
    expect(warning).not.toContain("Keyed\n");
    expect(warning).not.toContain("c".repeat(12));
  });

  it("is undefined when every commit has the prefix or is a merge", () => {
    expect(
      unkeyedCommitWarning("PRJ-1", "b", [commit("a", "PRJ-1: x"), commit("c", "Merge", true)]),
    ).toBeUndefined();
    expect(unkeyedCommitWarning("PRJ-1", "b", [])).toBeUndefined();
  });

  it("speaks of one commit in the singular", () => {
    expect(unkeyedCommitWarning("K-1", "b", [commit("a", "x")])).toContain(
      "1 new commit does not start",
    );
  });
});
