import { describe, expect, it } from "vitest";
import { ISENGARD_MARKER } from "../src/core/pull-request-marker.ts";
import {
  NO_REVIEW_REPORT,
  countChecklist,
  hasReviewReport,
  mergeReviewRequirements,
  missingReviewReport,
  parseReviewReport,
  renderReviewReport,
  reviewFirstLine,
  reviewReportRequest,
  type ReviewReport,
} from "../src/core/review-report.ts";

const checked = {
  criterion: 1,
  text: "Login creates the private folder",
  checked: true,
  how: "ran it, the folder has the right permissions",
};
const unchecked = {
  criterion: 2,
  text: "The button works on mobile",
  checked: false,
  how: "not checked, no browser in the sandbox",
};
const report: ReviewReport = {
  verdict: "ready",
  requirements: [checked],
  triedOn: "a throwaway project, not real data",
  fixed: [],
  privateDetails: "none",
};
const tag = (value: unknown) =>
  `<review-report>\n${typeof value === "string" ? value : JSON.stringify(value)}\n</review-report>`;
const waiting = {
  ...unchecked,
  text: "Project checks pass",
  how: "left for the configured check",
  waitsForCheck: true,
} as const;
const waitingReport: ReviewReport = { ...report, requirements: [waiting] };

describe("parseReviewReport", () => {
  it("reads only the last tag and omits invalid entries", () => {
    const reply = tag({
      ...report,
      requirements: [
        null,
        { ...checked, criterion: 0 },
        { ...checked, criterion: 1.5 },
        { ...checked, text: "" },
        { ...checked, checked: "true" },
        { ...checked, how: " " },
        checked,
      ],
    });
    expect(parseReviewReport(`${tag({ verdict: "look-first" })}\n${reply}`)).toEqual({ report });
  });

  it("says why an unreadable reply cannot be parsed", () => {
    expect(parseReviewReport("no tag").problem).toContain("no <review-report> tag");
    expect(parseReviewReport(`${tag(report)}\n${tag("{nope")}`).problem).toContain("valid JSON");
    expect(parseReviewReport(tag("[]")).problem).toContain("must be an object");
  });

  it("keeps only a true waitsForCheck on an unchecked requirement", () => {
    expect(parseReviewReport(tag(waitingReport))).toEqual({ report: waitingReport });
    const reply = tag({
      ...report,
      requirements: [
        { ...checked, waitsForCheck: true },
        { ...unchecked, waitsForCheck: "true" },
        { ...unchecked, criterion: 3, waitsForCheck: false },
      ],
    });
    expect(parseReviewReport(reply)).toEqual({
      report: { ...report, requirements: [checked, unchecked, { ...unchecked, criterion: 3 }] },
    });
  });
});

describe("checklist and missing report fields", () => {
  it("counts ticked and unticked checklist items", () => {
    expect(
      countChecklist(
        "# Ticket\r\n- [x] first\r\n  - [ ] second\n- [X] third\n- ordinary list item\nText with - [ ] inline",
      ),
    ).toBe(3);
    expect(countChecklist("# Ticket\nNo checklist")).toBe(0);
  });

  it("names the missing criterion numbers in checklist order", () => {
    const parsed = parseReviewReport(
      tag({ ...report, requirements: [unchecked, { ...checked, how: "" }] }),
    );
    expect(missingReviewReport(parsed.report, 4)).toEqual({ criteria: [1, 3, 4], fields: [] });
  });

  it("requires an entry with no checklist and accepts the reviewer's own numbering", () => {
    expect(missingReviewReport(report, 0)).toEqual({ criteria: [], fields: [] });
    expect(missingReviewReport({ ...report, requirements: [] }, 0).fields).toEqual([
      "at least one requirement",
    ]);
    expect(
      missingReviewReport({ ...report, requirements: [{ ...checked, criterion: 7 }] }, 0),
    ).toEqual({ criteria: [], fields: [] });
  });

  it("reports all missing or invalid fields", () => {
    const { report: partial } = parseReviewReport(
      tag({
        verdict: "look-first",
        reason: " ",
        triedOn: "",
        privateDetails: "details",
        fixed: [4],
      }),
    );
    expect(missingReviewReport(partial, 1)).toEqual({
      criteria: [1],
      fields: ["reason for look-first", "triedOn", "privateDetails", "fixed"],
    });
    expect(missingReviewReport({ requirements: [] }, 1).fields).toContain("verdict");
  });

  it("asks for the whole report again and names the gaps or parse problem", () => {
    const gaps = { criteria: [1, 3], fields: ["triedOn"] };
    const request = reviewReportRequest(gaps, undefined);
    expect(request).toContain("criteria 1, 3");
    expect(request).toContain("triedOn");
    expect(request).toContain("whole report again");
    expect(request).toContain("<review-report>");
    expect(request).toContain("Do not change any files.");
    expect(reviewReportRequest(gaps, "no tag found")).toContain("no tag found");
  });
});

it("fills and replaces entries by criterion, in criterion order", () => {
  const replacement = { ...unchecked, checked: true };
  const third = { ...checked, criterion: 3 };
  expect(mergeReviewRequirements([third, unchecked], [replacement, checked])).toEqual([
    checked,
    replacement,
    third,
  ]);
});

describe("reviewFirstLine", () => {
  const look = {
    ...report,
    verdict: "look-first",
    reason: "Review mobile",
    requirements: [unchecked],
  } as const;

  it("puts a failed check ahead of the human check and the reviewer", () => {
    expect(
      reviewFirstLine(look, { checkOutcome: "failed", ticketStatus: "ready-for-human" }),
    ).toEqual({
      verdict: "look-first",
      reason: "the project's check failed",
      line: "**Look at this first:** the project's check failed",
    });
  });

  it("puts the human check ahead of unchecked criteria and keeps the reviewer's reason when given", () => {
    const context = { ticketStatus: "ready-for-human" };
    expect(reviewFirstLine({ ...report, requirements: [unchecked] }, context).reason).toBe(
      "a check is left for you",
    );
    expect(reviewFirstLine(look, context).line).toBe("**Look at this first:** Review mobile");
  });

  it("uses the reason or the number of unchecked criteria even when the reviewer said ready", () => {
    expect(reviewFirstLine({ ...report, requirements: [unchecked] })).toEqual({
      verdict: "look-first",
      reason: "1 unchecked criterion",
      line: "**Look at this first:** 1 unchecked criterion",
    });
    expect(
      reviewFirstLine({ ...report, requirements: [unchecked, { ...unchecked, criterion: 3 }] })
        .reason,
    ).toBe("2 unchecked criteria");
    expect(reviewFirstLine(look).reason).toBe("Review mobile");
  });

  it("otherwise keeps the reviewer's verdict", () => {
    expect(reviewFirstLine(report)).toEqual({ verdict: "ready", line: "**Ready for you**" });
    expect(reviewFirstLine({ ...look, requirements: [checked] })).toEqual({
      verdict: "look-first",
      reason: "Review mobile",
      line: "**Look at this first:** Review mobile",
    });
  });
});

describe("requirements waiting for Isengard's check", () => {
  it.each([
    {
      attention: "another unchecked criterion",
      report: { ...waitingReport, requirements: [waiting, { ...unchecked, criterion: 3 }] },
      context: { checkOutcome: "passed" },
      reason: "1 unchecked criterion",
    },
    {
      attention: "a look-first verdict",
      report: { ...waitingReport, verdict: "look-first", reason: "Review mobile" },
      context: { checkOutcome: "passed" },
      reason: "Review mobile",
    },
    {
      attention: "a ready-for-human ticket",
      report: waitingReport,
      context: { checkOutcome: "passed", ticketStatus: "ready-for-human" },
      reason: "a check is left for you",
    },
    {
      attention: "an unchecked criterion without the field",
      report: { ...report, requirements: [unchecked] },
      context: { checkOutcome: "passed" },
      reason: "1 unchecked criterion",
    },
  ] as const)(
    "keeps asking for attention after the check passes with $attention",
    ({ report: pending, context, reason }) => {
      expect(reviewFirstLine(pending, context).line).toBe(`**Look at this first:** ${reason}`);
    },
  );

  it.each([
    { context: { checkOutcome: "failed" }, reason: "the project's check failed" },
    { context: {}, reason: "1 unchecked criterion" },
  ] as const)("keeps a waiting criterion unchecked with $reason", ({ context, reason }) => {
    const { markdown } = renderReviewReport({ report: waitingReport, commit: "1a2b3c4", context });
    expect(markdown.split("\n").at(0)).toBe(`**Look at this first:** ${reason}`);
    expect(markdown).toContain("- ⚠️ Project checks pass");
  });
});

describe("renderReviewReport", () => {
  it("writes the spec's layout and ends with the reviewed commit", () => {
    expect(
      renderReviewReport({
        report: {
          ...report,
          verdict: "look-first",
          reason: "the page was not opened in a browser.",
          requirements: [checked, unchecked],
          fixed: ["one missing test"],
        },
        commit: "1a2b3c4",
      }).markdown,
    ).toBe(
      [
        "**Look at this first:** the page was not opened in a browser.",
        "",
        "**Requirements**",
        "- ✅ Login creates the private folder: *ran it, the folder has the right permissions*",
        "- ⚠️ The button works on mobile: *not checked, no browser in the sandbox*",
        "",
        "**Tried on:** a throwaway project, not real data",
        "**Fixed by the reviewer:** one missing test",
        "**Private details:** none found",
        "",
        "*Written by the reviewer at `1a2b3c4`.*",
      ].join("\n"),
    );
  });

  it("writes empty fixes, settled private details and later commits", () => {
    const { markdown } = renderReviewReport({
      report: { ...report, privateDetails: "settled" },
      commit: "1a2b3c4",
      laterCommits: [
        { shortHash: "5d6e7f8", subject: "A lesson" },
        { shortHash: "9abcdef", subject: "Another lesson" },
      ],
    });
    expect(markdown).toContain(
      "**Fixed by the reviewer:** nothing\n**Private details:** settled with the developer",
    );
    expect(
      markdown.endsWith(
        "*Written by the reviewer at `1a2b3c4`.*\nCommits after the review: `5d6e7f8` A lesson, `9abcdef` Another lesson.",
      ),
    ).toBe(true);
    expect(NO_REVIEW_REPORT).toBe(
      "**The reviewer gave no report.** Nothing below says what was checked.",
    );
  });

  it("puts report text on one line and cuts it to 300 characters", () => {
    const triedOn = `first\r\n second\u2028${"a".repeat(300)} truncated`;
    const { markdown } = renderReviewReport({ report: { ...report, triedOn }, commit: "1a2b3c4" });
    expect(markdown).toContain(`**Tried on:** first second ${"a".repeat(287)}\n`);
  });
});

it.each([
  "@someone",
  "#12",
  "GH-12",
  "owner/repo#12",
  "Fixes #12",
  "Closes owner/repo#12",
  "[site](https://example.test)",
  "https://example.test",
  "www.example.test",
  "<https://example.test>",
  "<b>HTML</b>",
  "<!--other comment-->",
])("renders %s as inert text in every field and in commit subjects", (text) => {
  const { markdown } = renderReviewReport({
    report: {
      ...report,
      verdict: "look-first",
      reason: text,
      triedOn: text,
      fixed: [text],
      requirements: [{ ...checked, text, how: text }],
    },
    commit: "1a2b3c4",
    laterCommits: [{ shortHash: "5d6e7f8", subject: text }],
  });
  expect(markdown.split(`\` ${text} \``)).toHaveLength(7);
});

it("keeps quoted HTML comments from matching Isengard's raw marker", () => {
  const { markdown } = renderReviewReport({
    report: { ...report, triedOn: `quoted ${ISENGARD_MARKER}` },
    commit: "1a2b3c4",
    laterCommits: [{ shortHash: "5d6e7f8", subject: ISENGARD_MARKER }],
  });
  expect(markdown).not.toContain(ISENGARD_MARKER);
  expect(markdown).toContain("**Tried on:** ` quoted <!-- ` ` isengard --> `\n");
});

it("uses a code span delimiter longer than any run of backticks in a field", () => {
  const { markdown } = renderReviewReport({
    report: { ...report, triedOn: "` ``` @someone" },
    commit: "1a2b3c4",
  });
  expect(markdown).toContain("**Tried on:** ```` ` ``` @someone ````\n");
});

describe("hasReviewReport", () => {
  it("recognises a rendered report with LF, CRLF, or later commits", () => {
    const plain = renderReviewReport({ report, commit: "1a2b3c4" }).markdown;
    const body = `${plain}\n\nImplements \`.scratch/f/issues/01.md\`.`;
    expect(hasReviewReport(body)).toBe(true);
    expect(hasReviewReport(body.replaceAll("\n", "\r\n"))).toBe(true);
    const withLater = renderReviewReport({
      report,
      commit: "1a2b3c4",
      laterCommits: [{ shortHash: "5d6e7f8", subject: "A lesson" }],
    }).markdown;
    expect(hasReviewReport(`${withLater}\n\nImplements \`.scratch/f/issues/01.md\`.`)).toBe(true);
  });

  it("returns false for no-report, empty, or plain pull request bodies", () => {
    expect(hasReviewReport("")).toBe(false);
    expect(hasReviewReport("Implements `.scratch/f/issues/01.md`.")).toBe(false);
    expect(hasReviewReport(`${NO_REVIEW_REPORT}\n\nImplements \`.scratch/f/issues/01.md\`.`)).toBe(
      false,
    );
    expect(hasReviewReport("Quoted `*Written by the reviewer at `1a2b3c4`.*` in prose.")).toBe(
      false,
    );
  });
});
