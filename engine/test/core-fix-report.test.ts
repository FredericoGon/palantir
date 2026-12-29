import { describe, expect, it } from "vitest";
import {
  AS_ASKED,
  buildSummary,
  missingLabels,
  parseFixReport,
  quotesNote,
  reportRequest,
} from "../src/core/fix-report.ts";
import { ISENGARD_MARKER } from "../src/core/pull-request-marker.ts";

const tag = (value: unknown) =>
  `text\n<fix-report>\n${typeof value === "string" ? value : JSON.stringify(value)}\n</fix-report>\n`;

describe("parseFixReport", () => {
  it("reads the last <fix-report> tag and keeps only valid entries", () => {
    const { report, problem } = parseFixReport(
      `${tag({ N: { result: "no-change", explanation: "old" } })}${tag({ N: { result: "changed", explanation: " Done. " }, C1: { result: "maybe", explanation: "x" }, C2: { result: "changed", explanation: "" } })}`,
    );
    expect(problem).toBeUndefined();
    expect(report).toEqual({ N: { result: "changed", explanation: "Done." } });
  });

  it("says why a reply cannot be read", () => {
    expect(parseFixReport("no tag").problem).toMatch(/no <fix-report> tag/);
    expect(parseFixReport(tag("{nope")).problem).toMatch(/valid JSON/);
    expect(parseFixReport(tag("[]")).problem).toMatch(/object keyed by label/);
  });
});

describe("missingLabels and reportRequest", () => {
  it("lists the labels without an entry, in order", () => {
    expect(missingLabels({ N: { result: "changed", explanation: "x" } }, ["C1", "N", "K"])).toEqual(
      ["C1", "K"],
    );
    expect(reportRequest(["C1", "K"], undefined)).toContain("no valid entry for C1, K");
    expect(reportRequest(["N"], "no <fix-report> tag was found in the reply")).toContain(
      "each of N",
    );
  });
});

describe("quotesNote", () => {
  const note = "Short\nRename the helper to say what it does";
  it("matches a line of 20 characters or more word for word, and nothing shorter", () => {
    expect(quotesNote(note, "I will Rename the helper to say what it does.")).toBe(true);
    expect(quotesNote(note, "Short")).toBe(false);
    expect(quotesNote(note, "rename the helper to say what it does")).toBe(false);
  });
});

describe("buildSummary", () => {
  const report = { N: { result: "disagreed", explanation: "Kept the old name." } } as const;

  it("builds the note's entry from the report, the check's result and the marker last", () => {
    const text = buildSummary({
      report,
      labels: ["N"],
      note: "Rename it please",
      check: "fixed",
      sandbox: "bwrap",
    });
    expect(text).toContain(
      "### From the developer's note\n\nDone, with a disagreement. Kept the old name.",
    );
    expect(text).toContain("passed after one fix-up");
    expect(text).toContain("Isengard ran the check in its sandbox for this fix");
    expect(text.endsWith(`\n\n${ISENGARD_MARKER}`)).toBe(true);
  });

  it("replaces an explanation that quotes the note, and never prints the note", () => {
    const note = "Rename the helper to say what it does";
    const quoting = { N: { result: "changed", explanation: `As you said, ${note}.` } } as const;
    const text = buildSummary({
      report: quoting,
      labels: ["N"],
      note,
      check: "none",
      sandbox: "no-sandbox",
    });
    expect(text).toContain(AS_ASKED);
    expect(text).not.toContain(note);
    expect(text).not.toContain("Isengard ran the check");
  });

  it("has no entry for a label the fix did not have", () => {
    const text = buildSummary({
      report: {},
      labels: [],
      note: null,
      check: "not-run",
      sandbox: "no-sandbox",
    });
    expect(text).not.toContain("From the developer's note");
    expect(text).not.toContain("Isengard ran the check");
  });
});
