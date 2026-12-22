import { describe, expect, it } from "vitest";
import {
  INBOX_RETRO_EXTRA,
  keepsBackLesson,
  retroCommitWarning,
  retroExtra,
} from "../src/core/project-lessons.ts";

describe("retroExtra", () => {
  it("adds nothing with commit", () => {
    expect(retroExtra("commit")).toBeUndefined();
    expect(retroExtra("commit", "Own extra.")).toBe("Own extra.");
  });

  it("puts the inbox instruction after the role's own extra", () => {
    expect(retroExtra("inbox")).toBe(INBOX_RETRO_EXTRA);
    expect(retroExtra("inbox", "Own extra.")).toBe(`Own extra.\n\n${INBOX_RETRO_EXTRA}`);
  });
});

describe("keepsBackLesson", () => {
  it("keeps back only a project lesson the retro committed, and only with commit", () => {
    expect(keepsBackLesson("commit", "project-lesson", true)).toBe(true);
    expect(keepsBackLesson("commit", "project-lesson", false)).toBe(false);
    expect(keepsBackLesson("commit", "role-lesson", true)).toBe(false);
    expect(keepsBackLesson("inbox", "project-lesson", true)).toBe(false);
  });
});

describe("retroCommitWarning", () => {
  const sha = "0123456789abcdef0123456789abcdef01234567";

  it("warns only with inbox and a retro commit, naming the branch and the commit", () => {
    expect(retroCommitWarning("commit", "b", [sha])).toBeUndefined();
    expect(retroCommitWarning("inbox", "b", [])).toBeUndefined();
    expect(retroCommitWarning("inbox", "sandcastle/f/01-a", [sha])).toMatch(
      /^Branch sandcastle\/f\/01-a holds a retro commit \(0123456789ab\)/,
    );
  });
});
