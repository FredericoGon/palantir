import { describe, expect, it } from "vitest";
import {
  finalPullRequestBody,
  finalPullRequestTitle,
  formatTicketList,
  parseSpecTitle,
  replaceTicketList,
  TICKET_LIST_END,
  TICKET_LIST_START,
} from "../src/core/final-pull-request.ts";

describe("parseSpecTitle", () => {
  it("reads the first H1 heading and strips a leading Spec: prefix", () => {
    expect(parseSpecTitle("# Spec: Export as CSV\n\n**Status:** planned\n")).toBe("Export as CSV");
    expect(parseSpecTitle("# spec:   Export as CSV  \n")).toBe("Export as CSV");
    expect(parseSpecTitle("# Export as CSV\n")).toBe("Export as CSV");
  });

  it("returns undefined when the spec is missing or has no title", () => {
    expect(parseSpecTitle(undefined)).toBeUndefined();
    expect(parseSpecTitle("**Status:** planned\n")).toBeUndefined();
    expect(parseSpecTitle("# Spec:\n")).toBeUndefined();
    expect(parseSpecTitle("## Not an H1\n")).toBeUndefined();
  });
});

describe("finalPullRequestTitle", () => {
  const spec = "# Spec: Export as CSV\n\n**Status:** planned\n";

  it("prefixes the spec title with the ticket key or the feature name", () => {
    expect(finalPullRequestTitle("prj-123-csv-export", spec, "PRJ-123")).toBe(
      "PRJ-123: Export as CSV",
    );
    expect(finalPullRequestTitle("csv-export", spec, undefined)).toBe("csv-export: Export as CSV");
  });

  it("keeps a spec title that has no Spec: prefix", () => {
    expect(finalPullRequestTitle("csv-export", "# Export as CSV\n", undefined)).toBe(
      "csv-export: Export as CSV",
    );
  });

  it("uses the feature name in place of a missing spec title", () => {
    expect(finalPullRequestTitle("csv-export", undefined, undefined)).toBe("csv-export");
    expect(finalPullRequestTitle("csv-export", "**Status:** planned\n", undefined)).toBe(
      "csv-export",
    );
    expect(finalPullRequestTitle("prj-123-csv-export", undefined, "PRJ-123")).toBe(
      "PRJ-123: prj-123-csv-export",
    );
  });
});

describe("finalPullRequestBody", () => {
  const tickets = [
    { id: "csv/01", title: "01: Export rows", status: "done" },
    { id: "csv/02", title: "02: Custom delimiter", status: "wontfix" },
    { id: "csv/03", title: "03: Header row", status: "done" },
  ];

  it("wraps the ticket list in hidden markers and marks wontfix tickets as left out", () => {
    const list = formatTicketList(tickets);
    const lines = list.split("\n");
    expect(lines.at(0)).toBe(TICKET_LIST_START);
    expect(lines.at(-1)).toBe(TICKET_LIST_END);
    expect(lines).toContain("- `csv/01`: 01: Export rows");
    expect(lines).toContain("- `csv/02`: 02: Custom delimiter (wontfix, left out)");
    expect(lines).toContain("- `csv/03`: 03: Header row");
  });

  it("includes the spec path, marked ticket list, checks note and merge instructions", () => {
    const body = finalPullRequestBody(".scratch/csv/spec.md", tickets);
    expect(body).toContain("`.scratch/csv/spec.md`");
    expect(body).toContain(TICKET_LIST_START);
    expect(body).toContain(TICKET_LIST_END);
    expect(body.indexOf(TICKET_LIST_START)).toBeLessThan(body.indexOf("csv/01"));
    expect(body.indexOf("csv/03")).toBeLessThan(body.indexOf(TICKET_LIST_END));
    expect(body).toContain("wontfix");
    expect(body).toContain("left out");
    expect(body).toMatch(/reviewed and checked on its own/i);
    expect(body).toMatch(/did not check the feature as a whole/i);
    expect(body).toMatch(/squash or a merge commit/i);
    expect(body).toContain("Rebase and merge");
  });
});

describe("replaceTicketList", () => {
  const initial = [{ id: "csv/01", title: "01: Export rows", status: "done" }];
  const extended = [
    { id: "csv/01", title: "01: Export rows", status: "done" },
    { id: "csv/02", title: "02: Custom delimiter", status: "wontfix" },
    { id: "csv/03", title: "03: Header row", status: "done" },
  ];

  it("replaces only what is between the markers and keeps surrounding text verbatim", () => {
    const before = "Developer intro with   spaces\n\n> A custom note.\n\n";
    const after = "\n\n## Reviewer checklist\n- [ ] Eyeball output\n  Trailing indent ";
    const body = `${before}${formatTicketList(initial)}${after}`;

    const refreshed = replaceTicketList(body, extended);
    expect(refreshed).toBe(`${before}${formatTicketList(extended)}${after}`);
    expect(replaceTicketList(refreshed, extended)).toBe(refreshed);
  });

  it("preserves CRLF line endings so unchanged bodies match exactly", () => {
    const crlfList = formatTicketList(initial).replace(/\n/g, "\r\n");
    const body = `Intro\r\n\r\n${crlfList}\r\n\r\nOutro`;

    expect(replaceTicketList(body, initial)).toBe(body);

    const updated = replaceTicketList(body, extended);
    const expectedList = formatTicketList(extended).replace(/\n/g, "\r\n");
    expect(updated).toBe(`Intro\r\n\r\n${expectedList}\r\n\r\nOutro`);
  });

  it("adds the marked list at the end when markers are missing and is idempotent", () => {
    const list = formatTicketList(initial);
    expect(replaceTicketList("", initial)).toBe(list);
    expect(replaceTicketList("   \n", initial)).toBe(list);

    const noNewline = replaceTicketList("Hand-written summary.", initial);
    expect(noNewline).toBe(`Hand-written summary.\n\n${list}`);
    expect(replaceTicketList(noNewline, initial)).toBe(noNewline);

    const oneNewline = replaceTicketList("Hand-written summary.\n", initial);
    expect(oneNewline).toBe(`Hand-written summary.\n\n${list}`);

    const twoNewlines = replaceTicketList("Hand-written summary.\n\n", initial);
    expect(twoNewlines).toBe(`Hand-written summary.\n\n${list}`);
  });

  it("appends at the end when only one marker is present or markers are reversed, without duplicating on repeat", () => {
    const list = formatTicketList(initial);
    const cases = [
      `Intro\n${TICKET_LIST_START}\nDeveloper text after orphaned start`,
      `Intro\n${TICKET_LIST_END}\nDeveloper text after orphaned end`,
      `Intro\n${TICKET_LIST_END}\nmiddle\n${TICKET_LIST_START}`,
    ];
    for (const body of cases) {
      const first = replaceTicketList(body, initial);
      expect(first).toBe(`${body}\n\n${list}`);
      expect(replaceTicketList(first, initial)).toBe(first);
      const second = replaceTicketList(first, extended);
      expect(second).toBe(`${body}\n\n${formatTicketList(extended)}`);
    }
  });
});
