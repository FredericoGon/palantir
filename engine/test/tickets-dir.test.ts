import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config.ts";
import { formatTickets, tickets } from "../src/overview.ts";
import { planRefusal } from "../src/plan.ts";
import { buildPrompt } from "../src/roles.ts";
import { listTickets, planPullRequestBody, planTicket } from "../src/tickets.ts";

let dir: string;

const writeConfig = (file: string, config: unknown) => {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard", file), JSON.stringify(config));
};

const write = (path: string, text: string) => {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), text);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-tickets-dir-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("the ticketsDir setting", () => {
  it("defaults to .scratch", () => {
    expect(loadConfig(dir).ticketsDir).toBe(".scratch");
  });

  it("is read from the config, without a trailing slash", () => {
    writeConfig("config.json", { ticketsDir: "docs/tickets/" });
    expect(loadConfig(dir).ticketsDir).toBe("docs/tickets");
  });

  it("is replaced by the local config", () => {
    writeConfig("config.json", { ticketsDir: "docs/tickets" });
    writeConfig("config.local.json", { ticketsDir: "specs" });
    expect(loadConfig(dir).ticketsDir).toBe("specs");
  });

  it.each([
    [""],
    ["/abs/path"],
    ["../outside"],
    ["a/../b"],
    ["a\\b"],
    ["."],
    ["./"],
    [".git"],
    [".git/tickets"],
    [".isengard"],
    [".isengard/specs"],
    ["a//b"],
    ["a/./b"],
    ["a\u0001b"],
    [3],
  ])("refuses %j", (value) => {
    writeConfig("config.json", { ticketsDir: value });
    expect(() => loadConfig(dir)).toThrow(ConfigError);
    expect(() => loadConfig(dir)).toThrow(/"ticketsDir" can't be used/);
  });

  it("reads ./docs/tickets/ as docs/tickets", () => {
    writeConfig("config.json", { ticketsDir: "./docs/tickets/" });
    expect(loadConfig(dir).ticketsDir).toBe("docs/tickets");
  });
});

describe("a project that keeps its specs and tickets in docs/tickets", () => {
  beforeEach(() => {
    writeConfig("config.json", { ticketsDir: "docs/tickets" });
    write("docs/tickets/csv-export/spec.md", "# Spec\n\n**Status:** ready-for-planner\n");
    write("docs/tickets/pdf-export/spec.md", "# Spec\n\n**Status:** planned\n");
    write(
      "docs/tickets/pdf-export/issues/01-a.md",
      "# 01: A\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n",
    );
    write(".scratch/old/issues/01-ignored.md", "# 01: Ignored\n\n**Status:** ready-for-agent\n");
  });

  it("lists the tickets of that folder only, with their paths", () => {
    const found = listTickets(dir, loadConfig(dir));
    expect(found.map((t) => [t.id, t.path])).toEqual([
      ["pdf-export/01", "docs/tickets/pdf-export/issues/01-a.md"],
    ]);
  });

  it("shows the features and the spec paths of that folder in the overview", () => {
    const overview = tickets({ cwd: dir });
    expect(overview.features.map((f) => [f.slug, f.specPath, f.plan])).toEqual([
      ["csv-export", "docs/tickets/csv-export/spec.md", "ready"],
      ["pdf-export", "docs/tickets/pdf-export/spec.md", "planned"],
    ]);
    expect(formatTickets(overview, loadConfig(dir).ticketsDir)).toContain(
      "docs/tickets/pdf-export/spec.md",
    );
  });

  it("puts the spec of a planning session in that folder", () => {
    const config = loadConfig(dir);
    expect(planTicket(config, "csv-export").path).toBe("docs/tickets/csv-export/spec.md");
  });

  it("allows planning a feature that has no issues folder, and refuses one that has", () => {
    const config = loadConfig(dir);
    expect(
      planRefusal(dir, "csv-export", "sandcastle/csv-export/plan", config.ticketsDir),
    ).toBeUndefined();
    write("docs/tickets/csv-export/issues/01-a.md", "# 01: A\n");
    expect(
      planRefusal(dir, "csv-export", "sandcastle/csv-export/plan", config.ticketsDir),
    ).toContain("docs/tickets/csv-export/issues/");
  });

  it("names the spec and the issues folder in a role's prompt", () => {
    const config = loadConfig(dir);
    const ticket = listTickets(dir, config).find((t) => t.id === "pdf-export/01");
    if (!ticket) throw new Error("the ticket is missing");
    const prompt = buildPrompt("implementer", {
      projectDir: dir,
      ticketsDir: config.ticketsDir,
      ticket,
      baseBranch: "main",
    });
    expect(prompt).toContain("## The feature spec (`docs/tickets/pdf-export/spec.md`)");
    expect(prompt).toContain("**Status:** planned");
    const planPrompt = buildPrompt("planner", {
      projectDir: dir,
      ticketsDir: config.ticketsDir,
      ticket: planTicket(config, "csv-export"),
      baseBranch: "main",
    });
    expect(planPrompt).toContain("the tickets go in `docs/tickets/csv-export/issues/`");
  });

  it("names the spec in a plan's pull request body", () => {
    expect(planPullRequestBody("docs/tickets/csv-export/spec.md", [])).toContain(
      "`docs/tickets/csv-export/spec.md`",
    );
  });
});
