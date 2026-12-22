import { describe, expect, it } from "vitest";
import {
  pullRequestTitle,
  ticketKey,
  ticketKeyFor,
  ticketKeyProblem,
} from "../src/core/ticket-key.ts";

describe("ticketKey", () => {
  it("returns the first match in the feature name, ignoring case, in capitals", () => {
    expect(ticketKey("PRJ-\\d+", "prj-123-export")).toBe("PRJ-123");
    expect(ticketKey("PRJ-\\d+", "x-prj-7-and-prj-8")).toBe("PRJ-7");
  });

  it("returns undefined without a pattern or without a match", () => {
    expect(ticketKey(undefined, "prj-123-export")).toBeUndefined();
    expect(ticketKey("PRJ-\\d+", "export")).toBeUndefined();
  });
});

describe("ticketKeyFor", () => {
  it("warns once, naming the pattern and the feature, when the pattern does not match", () => {
    const warnings: string[] = [];
    expect(ticketKeyFor("PRJ-\\d+", "export", (line) => warnings.push(line))).toBeUndefined();
    expect(warnings).toHaveLength(1);
    expect(warnings.at(0)).toContain("PRJ-\\d+");
    expect(warnings.at(0)).toContain('"export"');
  });

  it("does not warn with a match or without a pattern", () => {
    const warnings: string[] = [];
    expect(ticketKeyFor("PRJ-\\d+", "prj-1-a", (line) => warnings.push(line))).toBe("PRJ-1");
    expect(ticketKeyFor(undefined, "a", (line) => warnings.push(line))).toBeUndefined();
    expect(warnings).toEqual([]);
  });
});

describe("ticketKeyProblem", () => {
  it("accepts a valid pattern that needs some text", () => {
    expect(ticketKeyProblem("PRJ-\\d+")).toBeUndefined();
  });

  it("refuses an invalid expression and one that matches empty text", () => {
    expect(ticketKeyProblem("PRJ-(")).toMatch(/not a valid regular expression/);
    expect(ticketKeyProblem("\\d*")).toMatch(/matches empty text/);
  });
});

describe("pullRequestTitle", () => {
  const ticket = { feature: "prj-123-export", title: "01: Export as CSV" };
  const planTicket = { feature: "prj-123-export", title: "prj-123-export: tickets", plan: true };

  it("starts with the key in place of the feature name", () => {
    expect(pullRequestTitle(ticket, "PRJ-123")).toBe("PRJ-123: 01: Export as CSV");
    expect(pullRequestTitle(planTicket, "PRJ-123")).toBe("PRJ-123: prj-123-export: tickets");
  });

  it("keeps today's titles without a key", () => {
    expect(pullRequestTitle(ticket, undefined)).toBe("prj-123-export: 01: Export as CSV");
    expect(pullRequestTitle(planTicket, undefined)).toBe("prj-123-export: tickets");
  });
});
