import { describe, expect, it } from "vitest";
import { questionLine } from "../src/core/question-line.ts";

const ASKED = "Which heading should the page display?";

describe("the line a run summary shows for a Question", () => {
  it("is the first line when the question stands beside its label", () => {
    expect(questionLine(`**What:** ${ASKED}\n**Why:** They differ.`)).toBe(`**What:** ${ASKED}`);
    expect(questionLine(`\n- **What**: ${ASKED}\n- **Why**: They differ.`)).toBe(
      `- **What**: ${ASKED}`,
    );
  });

  it.each(["**What**", "**What**:", "**What:**", "- **What**:", "### What", "__What__", "What:"])(
    "is the line below when %j stands alone",
    (label) => {
      expect(questionLine(`${label}\n\n${ASKED}\n\n**Why**\n\nThey differ.`)).toBe(ASKED);
    },
  );

  it("keeps a first line that only starts with the word", () => {
    expect(questionLine("What now?\nMore.")).toBe("What now?");
    expect(questionLine("Whatever\nMore.")).toBe("Whatever");
  });

  it("falls back to the label when nothing follows, and to nothing when empty", () => {
    expect(questionLine("**What**\n\n")).toBe("**What**");
    expect(questionLine(" \n")).toBe("");
  });
});
