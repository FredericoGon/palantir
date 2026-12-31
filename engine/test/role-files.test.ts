import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";
import { ROLES_DIR, buildPrompt, loadRoles, retroPrompt } from "../src/roles.ts";

let roles: string;
let project: string;

beforeEach(() => {
  roles = mkdtempSync(join(tmpdir(), "isengard-roles-"));
  project = mkdtempSync(join(tmpdir(), "isengard-proj-"));
  cpSync(ROLES_DIR, roles, { recursive: true });
});
afterEach(() => {
  for (const d of [roles, project]) rmSync(d, { recursive: true, force: true });
});

const edit = (file: string, change: (text: string) => string) => {
  const path = join(roles, file);
  writeFileSync(path, change(readFileSync(path, "utf8")));
};

describe("role files", () => {
  it("are the available roles, with includes replaced", () => {
    const all = loadRoles();
    expect(Object.keys(all)).toEqual(["fixer", "implementer", "merger", "planner", "reviewer"]);
    for (const { text } of Object.values(all)) {
      expect(text).not.toContain("{{include");
      expect(text).toContain("### Question <n>");
      expect(text.indexOf("## Purpose")).toBeLessThan(text.indexOf("## Inputs"));
    }
  });

  it("give the planner Opus and medium effort by default, and the checklist and Question text", () => {
    mkdirSync(join(project, ".isengard"));
    const configure = (agents: object) =>
      writeFileSync(join(project, ".isengard/config.json"), JSON.stringify({ pipeline: ["planner", "reviewer"], agents }));
    configure({});
    expect(loadConfig(project, roles).agents.planner).toEqual({ provider: "claude-code", model: "opus", effort: "medium" });
    configure({ planner: { model: "sonnet", effort: "high" } });
    expect(loadConfig(project, roles).agents.planner).toEqual({ provider: "claude-code", model: "sonnet", effort: "high" });
    const text = new Map(Object.entries(loadRoles())).get("planner")?.text;
    expect(text).toContain("# Spec checklist");
    expect(text).toContain("### Question <n>");
  });

  it("give the merger Opus and medium effort by default, which the project's settings override", () => {
    mkdirSync(join(project, ".isengard"));
    const configure = (agents: object) => writeFileSync(join(project, ".isengard/config.json"), JSON.stringify({ agents }));
    configure({});
    expect(loadConfig(project, roles).agents.merger).toBeUndefined();
    configure({ merger: {} });
    expect(loadConfig(project, roles).agents.merger).toEqual({ provider: "claude-code", model: "opus", effort: "medium" });
    configure({ merger: { model: "sonnet", effort: "high" } });
    expect(loadConfig(project, roles).agents.merger).toEqual({ provider: "claude-code", model: "sonnet", effort: "high" });
    // Only the project's own "pipeline" may not name the merger: Isengard sets this one itself.
    configure({});
    expect(loadConfig(project, roles, ["merger"]).agents.merger).toEqual({ provider: "claude-code", model: "opus", effort: "medium" });
    const text = new Map(Object.entries(loadRoles())).get("merger")?.text;
    expect(text).toContain("### Question <n>");
    expect(text).toContain("Never rebase");
    expect(text).toContain('"ours" is the ticket branch and "theirs" is the base');
    expect(text).toContain("git merge --abort");
    expect(text).toContain("Read the project's own guidance");
  });

  it("give the reviewer a plan check and keep its ticket steps", () => {
    const text = new Map(Object.entries(loadRoles())).get("reviewer")?.text;
    expect(text).toContain("### Reviewing a plan");
    expect(text).toContain("- do what the ticket asks and meet each acceptance criterion");
  });

  it("build a prompt that starts with the role and ends with the ticket and spec", () => {
    const ticket = { path: ".scratch/f/issues/01-a.md", branch: "b", feature: "f" } as never;
    const prompt = buildPrompt("implementer", { projectDir: project, ticketsDir: ".scratch", ticket, baseBranch: "main", ticketText: "T-TEXT" }, roles);
    expect(prompt.startsWith("# Role: implementer\n")).toBe(true);
    expect(prompt).toContain("## The ticket");
    expect(prompt).toContain("T-TEXT");
  });

  it("give the agent settings defaults from front matter, which a project's settings win over", () => {
    edit("reviewer.md", (t) => t.replace("model: sonnet", "model: opus\neffort: high"));
    expect(loadConfig(project, roles).agents.reviewer).toEqual({ provider: "claude-code", model: "opus", effort: "high" });
    mkdirSync(join(project, ".isengard"));
    writeFileSync(join(project, ".isengard/config.json"), JSON.stringify({ agents: { reviewer: { model: "haiku" } } }));
    expect(loadConfig(project, roles).agents.reviewer).toEqual({ provider: "claude-code", model: "haiku", effort: "high" });
  });

  const broken: [string, string, (t: string) => string, RegExp][] = [
    ["a missing section", "implementer.md", (t) => t.replace("## Steps", "## Stuff"), /implementer\.md: missing section "## Steps"/],
    [
      "sections out of order",
      "reviewer.md",
      (t) => t.replace("## Inputs", "## Tmp").replace("## Steps", "## Inputs").replace("## Tmp", "## Steps"),
      /reviewer\.md: sections are misplaced/,
    ],
    ["an unknown front matter key", "reviewer.md", (t) => t.replace("model: sonnet", "model: sonnet\ntools: x"), /reviewer\.md: unknown front matter key "tools"/],
    ["a missing include", "implementer.md", (t) => t.replace("{{include guidance}}", "{{include nope}}"), /implementer\.md: includes "nope" but shared\/nope\.md does not exist/],
    ["a wrong title", "implementer.md", (t) => t.replace("# Role: implementer", "# Role: other"), /implementer\.md: the first line/],
    ["a nested include", "shared/guidance.md", (t) => `${t}\n{{include question}}\n`, /shared\/guidance\.md: includes are one level deep/],
  ];
  it.each(broken)("fail on %s when the configuration loads, naming the file", (_n, file, change, message) => {
    edit(file, change);
    expect(() => loadConfig(project, roles)).toThrow(message);
  });
});

describe("the private-details rule", () => {
  const RULE = readFileSync(join(ROLES_DIR, "shared/private-details.md"), "utf8").trim();

  it("is in the implementer's and the fixer's text, and the retro's text holds the same sentence", () => {
    const loaded = new Map(Object.entries(loadRoles()));
    expect(loaded.get("implementer")?.text).toContain(RULE);
    expect(loaded.get("fixer")?.text).toContain(RULE);
    expect(retroPrompt()).toContain(RULE);
  });

  it("leaves the Question about a detail already on the branch to the reviewer", () => {
    const text = new Map(Object.entries(loadRoles())).get("implementer")?.text;
    expect(text).toContain("Ask a Question about a **Private detail** that is already in the ticket or on the branch");
  });

  it("fails the retro's check when its sentence differs from the shared file", () => {
    edit("shared/retro.md", (t) => t.replace("in anything you commit", "in any commit"));
    expect(retroPrompt(roles)).not.toContain(RULE);
  });
});

describe("role prompts and the project check", () => {
  const ticket = {
    feature: "f",
    number: "01",
    id: "f/01",
    name: "01-a",
    path: ".scratch/f/issues/01-a.md",
    title: "01: A",
    status: "done",
    blockedBy: [],
    branch: "b",
  };
  const details = { ticketsDir: ".scratch", ticket, baseBranch: "main", ticketText: "T-TEXT" };
  const commands = [
    "Before it opens the pull request, Isengard runs these check commands, in order, from the repository root:",
    "- `cd engine && npm run check`",
    "- `npm test`",
  ].join("\n");

  it("keeps the implementer's check instructions with and without a configured check", () => {
    const base = { ...details, projectDir: project };
    const checks = ["cd engine && npm run check", "npm test"];
    const plain = buildPrompt("implementer", base, roles);
    const prompt = buildPrompt("implementer", { ...base, check: checks }, roles);
    const check = `${commands}\nRun them yourself and make them pass before you finish.`;
    expect(plain).toContain("Run the project's checks and tests and fix any failures before you commit.");
    expect(plain).not.toContain("Isengard runs these check commands");
    expect(prompt).toContain(check);
    expect(prompt.replace(`\n\n${check}`, "")).toBe(plain);
  });

  it("lets a ticket's reviewer skip the configured check when its review only changes the ticket file or nothing", () => {
    const prompt = buildPrompt(
      "reviewer",
      { ...details, projectDir: project, check: ["cd engine && npm run check", "npm test"] },
      roles,
    );
    expect(prompt).toContain(commands);
    expect(prompt).toContain("If you changed any file other than the ticket's own file, including documentation");
    expect(prompt).toContain("run every command after your last change and make them pass");
    expect(prompt).toContain("If you changed nothing or only the ticket's own file, skip the full check");
    expect(prompt).toContain("Isengard runs it after your review.");
    expect(prompt).toContain('mark it with `"checked": false` and `"waitsForCheck": true`');
    expect(prompt).toContain("If it fails, Isengard gives the last role, usually you, a check fix-up.");
    expect(prompt).toContain(
      "Either way, run the tests that cover the change and try the changed behaviour against real data where you can.",
    );
    expect(prompt).toContain("Only say you ran a check if you actually ran it.");
    expect(prompt).not.toContain("Run them yourself and make them pass before you finish.");
    expect(prompt).not.toContain("Run the project's checks and tests and fix any failures before you commit.");
  });

  it("requires the reviewer to run the project's checks and tests when the Context has no check rule", () => {
    const prompt = buildPrompt("reviewer", { ...details, projectDir: project }, roles);
    expect(prompt).toContain(
      "If the Context gives no rule, run the project's checks and tests and fix any failures before you commit.",
    );
    expect(prompt).not.toContain("Isengard runs these check commands");
    expect(prompt).not.toContain("skip the full check");
  });

  it("leave the planner's and the merger's prompts without the check commands", () => {
    const plan = { path: ".scratch/f/spec.md", branch: "b", feature: "f", plan: true } as never;
    const merge = { path: ".scratch/f/issues/01-a.md", branch: "b", feature: "f" } as never;
    const base = { projectDir: project, ticketsDir: ".scratch", baseBranch: "main", ticketText: "T", check: ["npm test"] };
    expect(buildPrompt("planner", { ...base, ticket: plan }, roles)).not.toContain("npm test");
    expect(buildPrompt("reviewer", { ...base, ticket: plan }, roles)).not.toContain("npm test");
    expect(buildPrompt("merger", { projectDir: project, ticketsDir: ".scratch", ticket: merge, baseBranch: "main", ticketText: "T" }, roles)).not.toContain("check commands");
  });
});

const ONLY_KEYS = "This project's repository is not public: when you look for private details, look for passwords and keys only.";
const ALSO_NAMES = "This project's repository is public, or its visibility could not be read: when you look for private details, look for passwords and keys, and also for names of people, other projects and work details.";

describe("role prompts and the repository's visibility", () => {
  const ticket = { path: ".scratch/f/issues/01-a.md", branch: "b", feature: "f" } as never;
  const details = { ticketsDir: ".scratch", ticket, baseBranch: "main", ticketText: "T-TEXT" };

  it("tell the reviewer of a ticket to look for passwords and keys only when the repository is not public", () => {
    const prompt = buildPrompt("reviewer", { ...details, projectDir: project, visibility: "not-public" }, roles);
    expect(prompt).toContain(ONLY_KEYS);
    expect(prompt).not.toContain(ALSO_NAMES);
    expect(prompt.indexOf(ONLY_KEYS)).toBeGreaterThan(prompt.indexOf("# Context"));
    expect(prompt.indexOf(ONLY_KEYS)).toBeLessThan(prompt.indexOf("## The ticket"));
  });

  it("tell the reviewer of a ticket to look for names too when the repository is public or its visibility is unknown", () => {
    for (const visibility of ["public", undefined] as const) {
      const prompt = buildPrompt("reviewer", { ...details, projectDir: project, visibility }, roles);
      expect(prompt).toContain(ALSO_NAMES);
      expect(prompt).not.toContain(ONLY_KEYS);
    }
  });

  it("give the implementer and a plan's roles no such line", () => {
    const plan = { path: ".scratch/f/spec.md", branch: "b", feature: "f", plan: true } as never;
    for (const visibility of ["public", "not-public", undefined] as const) {
      const prompts = [
        buildPrompt("implementer", { ...details, projectDir: project, visibility }, roles),
        buildPrompt("planner", { ...details, projectDir: project, ticket: plan, visibility }, roles),
        buildPrompt("reviewer", { ...details, projectDir: project, ticket: plan, visibility }, roles),
      ];
      for (const prompt of prompts) expect(prompt).not.toMatch(/repository is (not )?public/);
    }
  });
});

describe("the merger role", () => {
  const mergerText = (): string => new Map(Object.entries(loadRoles())).get("merger")?.text ?? "";

  it("describes both starts, keeps the merge steps in order and says Isengard runs the check afterwards", () => {
    const text = mergerText();
    expect(text).toContain("### Merging the base");
    expect(text).toContain("### Fixing a failed check");
    expect(text).toContain("merge is already committed");
    expect(text).toContain("lists the failed commands");
    expect(text).toContain("Isengard runs the project's check afterwards");
    expect(text).toContain("run it yourself");

    const orderedSteps = [
      "Merge the given base commit into the ticket branch with `git merge`. Never rebase.",
      'During this merge "ours" is the ticket branch and "theirs" is the base.',
      "For each conflict, read what each side meant to do before you resolve it",
      "Compare the ticket's changes before and after the merge",
    ];
    let previous = -1;
    for (const step of orderedSteps) {
      const index = text.indexOf(step);
      expect(index).toBeGreaterThan(previous);
      previous = index;
    }
  });

  it("forbids loosening standards or repairing a broken base, and covers Questions and completion for both starts", () => {
    const text = mergerText();
    const mustNever = text.slice(text.indexOf("## Must never"), text.indexOf("## Done when"));
    expect(mustNever).toContain("Loosen the project's standards");
    expect(mustNever).toContain("grow a baseline");
    expect(mustNever).toContain("Repair what was already broken on the base");

    const doneWhen = text.slice(text.indexOf("## Done when"), text.indexOf("## When to ask a Question"));
    expect(doneWhen).toContain("Merging the base");
    expect(doneWhen).toContain("Fixing a failed check");

    const question = text.slice(text.indexOf("## When to ask a Question"));
    expect(question).toContain("git merge --abort");
    expect(question).toContain("no merge to abort");
  });
});

describe("planner and reviewer ticket size rules", () => {
  const roleText = (name: string): string => new Map(Object.entries(loadRoles())).get(name)?.text ?? "";

  it("instructs the planner on extended Size lines, rounding, exclusions, large and uncertain tickets", () => {
    const text = roleText("planner");
    expect(text).toContain("**Size:** <small|medium|large> (~<N> lines)");
    expect(text).toContain("right after `**Status:**`");
    expect(text).toContain("configured tickets directory");
    expect(text).toContain("scratch directory");
    expect(text).toContain("lockfiles");
    expect(text).toContain("generated files");
    expect(text).toContain("unrounded");
    expect(text).toContain("150");
    expect(text).toContain("500");
    expect(text).toContain("nearest 10");
    expect(text).toContain("nearest 50");
    expect(text).toContain("under 5 lines");
    expect(text).toContain("no requirement to split");
    expect(text).toContain("genuinely unsure");
  });

  it("instructs the reviewer to accept extended and bare Size lines, omission when unsure, and descriptive large", () => {
    const text = roleText("reviewer");
    const planSection = text.slice(text.indexOf("### Reviewing a plan"), text.indexOf("## Must never"));
    expect(planSection).toContain("**Size:** <small|medium|large> (~<N> lines)");
    expect(planSection).toContain("small");
    expect(planSection).toContain("medium");
    expect(planSection).toContain("large");
    expect(planSection).toContain("genuinely unsure");
    expect(planSection).toContain("no requirement to split");
  });
});
