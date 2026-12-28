import { chmodSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { listChat } from "../src/adapters/chat.ts";
import { finish } from "../src/adapters/finish.ts";
import { fix } from "../src/adapters/fix.ts";
import { commitStatus } from "../src/adapters/pull-request-branch.ts";
import { answer } from "../src/answer.ts";
import { loadConfig } from "../src/config.ts";
import { merge } from "../src/merge.ts";
import { formatTickets, tickets } from "../src/overview.ts";
import { plan } from "../src/plan.ts";
import { retry } from "../src/retry.ts";
import { run } from "../src/session.ts";
import { listTickets } from "../src/tickets.ts";
import { watch } from "../src/watch.ts";
import { NOTE_DONE } from "./fix-fixture.ts";
import {
  ask,
  commit,
  commitAll,
  dir,
  git,
  options,
  recordsText,
  said,
  setStatus,
  ticketPaths,
  ticketText,
  useTicketsDirProject,
  write,
  type Step,
} from "./tickets-dir-fixture.ts";

const TICKET = "docs/tickets/f/issues/01-first.md";
const SPEC = "docs/tickets/f/spec.md";
const OLD_TICKET = ".scratch/f/issues/01-first.md";
const BRANCH = "sandcastle/f/01-first";

/** The implementer finishes the ticket; every other role changes nothing. */
const finishes = (role: string): Step => ({
  shell:
    role === "implementer"
      ? `echo work > work.txt && ${setStatus(TICKET, "done")} && ${commit("work")}`
      : "true",
});

const runOnce = (act: (role: string, prompt: string) => Step) =>
  run({ ...options(act), dryRun: false });

const outcomes = (result: Awaited<ReturnType<typeof run>>) =>
  result.results.map((r) => [r.ticket.id, r.outcome]);

/** Nothing the command wrote or printed names the default folder, and the tickets there are as they were. */
const expectOnlyTheSetFolder = (branch = "main"): void => {
  expect(said.join("\n")).not.toContain(".scratch");
  expect(recordsText()).not.toContain(".scratch");
  expect(git(dir, "log", "--all", "--format=%B")).not.toContain(".scratch");
  expect(git(dir, "show", `${branch}:${OLD_TICKET}`)).toBe(ticketText("Old place").trim());
};

/** A ticket of the same name and another feature in `.scratch/`, which must not count. */
const addOldFolder = (): void => {
  write(OLD_TICKET, ticketText("Old place"));
  write(".scratch/f/spec.md", "# Spec: Old place\n\n**Status:** ready-for-planner\n");
  write(".scratch/old/issues/01-old.md", ticketText("Old feature"));
};

describe("commands on a ticket in docs/tickets, next to a .scratch folder", () => {
  useTicketsDirProject("docs/tickets");
  beforeEach(() => {
    addOldFolder();
    commitAll("tickets");
  });

  it("run finds the ticket, names its path in the prompt and records it", async () => {
    expect(outcomes(await runOnce(finishes))).toEqual([["f/01", "done"]]);
    expect(said.join("\n")).toContain(TICKET);
    expect(ticketPaths()).toEqual([TICKET]);
    expect(git(dir, "show", `${BRANCH}:${TICKET}`)).toContain("**Status:** done");
    expectOnlyTheSetFolder(BRANCH);
  });

  it("tickets lists that folder's tickets only", () => {
    const overview = tickets({ cwd: dir });
    expect(
      overview.features.map((f) => [f.slug, f.specPath, f.tickets.map((t) => t.path)]),
    ).toEqual([["f", SPEC, [TICKET]]]);
    said.push(JSON.stringify(overview), formatTickets(overview, loadConfig(dir).ticketsDir));
    expectOnlyTheSetFolder();
  });

  it("answer puts the answer in the ticket and resumes it", async () => {
    let asked = false;
    const act = (role: string): Step => {
      if (role !== "implementer" || asked) return finishes(role);
      asked = true;
      return { shell: ask(TICKET) };
    };
    await runOnce(act);
    expect(git(dir, "show", `${BRANCH}:${TICKET}`)).toContain("### Question 1");
    const result = await answer({ ...options(act), ticket: "f/01", text: "Take A." });
    expect(result).toMatchObject({ ticket: "f/01", resumed: true });
    const text = git(dir, "show", `${BRANCH}:${TICKET}`);
    expect(text).toContain("Take A.");
    expect(text).toContain("**Status:** done");
    expect(ticketPaths()).toEqual([TICKET]);
    expectOnlyTheSetFolder(BRANCH);
  });

  it("retry starts a failed ticket over, and the next run finds it again", async () => {
    await runOnce((role) => (role === "implementer" ? finishes(role) : { shell: "exit 1" }));
    retry({ cwd: dir, ticket: "f/01", log: (line) => said.push(line) });
    expect(outcomes(await runOnce(finishes))).toEqual([["f/01", "done"]]);
    expect(ticketPaths()).toEqual([TICKET]);
    expectOnlyTheSetFolder(BRANCH);
  });
});

describe("commands on finished work in docs/tickets, next to a .scratch folder", () => {
  useTicketsDirProject("docs/tickets");
  beforeEach(() => {
    addOldFolder();
    commitAll("tickets");
  });

  it("fix works on the ticket's pull request", async () => {
    await runOnce(finishes);
    const act = () => ({
      shell: `echo fixed > fixed.txt && ${commit("Rename the helper")}`,
      text: NOTE_DONE,
    });
    await fix({ ...options(act), ticket: "f/01", note: "Rename the helper" });
    expect(git(dir, "show", `origin/${BRANCH}:fixed.txt`)).toBe("fixed");
    expect(ticketPaths()).toEqual([TICKET]);
    expectOnlyTheSetFolder(`origin/${BRANCH}`);
  });

  it("merge brings the ticket's branch up to date with a merger", async () => {
    await runOnce(finishes);
    write("work.txt", "other work\n");
    commitAll("base moves");
    const before = said.length;
    const act = (_role: string, prompt: string): Step => {
      const base = /Merge the commit `([0-9a-f]{40})`/.exec(prompt)?.at(1) ?? "missing";
      const resolve = `echo both > work.txt && ${commit("Merge the base")}`;
      return { shell: `git merge -q --no-edit ${base}; ${resolve}` };
    };
    await merge({ ...options(act), ticket: "f/01" });
    expect(git(dir, "show", `origin/${BRANCH}:work.txt`)).toBe("both");
    expect(said.slice(before).join("\n")).toContain(TICKET);
    expect(ticketPaths()).toEqual([TICKET]);
    expectOnlyTheSetFolder(`origin/${BRANCH}`);
  });

  it("chat lists the conversations of the ticket", async () => {
    await runOnce(finishes);
    const list = await listChat({ cwd: dir, ticket: "f/01" });
    expect(list.conversations.map((c) => c.role)).toEqual(["reviewer", "implementer"]);
    said.push(JSON.stringify(list));
    expectOnlyTheSetFolder(BRANCH);
  });

  it("watch finds a ticket that only its own checkout has", async () => {
    const own = "docs/tickets/f/issues/02-second.md";
    write(own, ticketText("Second"));
    write(TICKET, ticketText("First", "done"));
    commitAll("second ticket");
    git(dir, "switch", "-q", "-c", "elsewhere", "HEAD~1");
    const act = (role: string): Step => ({
      shell: role === "implementer" ? `${setStatus(own, "done")} && ${commit("work")}` : "true",
    });
    const result = await watch({ ...options(act), maxChecks: 1, sleep: () => Promise.resolve() });
    expect(result.sessions.flatMap(outcomes)).toEqual([["f/02", "done"]]);
    expect(ticketPaths()).toEqual([own]);
    expectOnlyTheSetFolder();
  });
});

describe("commands on a spec in docs/tickets, next to a .scratch folder", () => {
  useTicketsDirProject("docs/tickets");
  beforeEach(() => {
    addOldFolder();
    rmSync(join(dir, "docs/tickets/f/issues"), { recursive: true });
    write(SPEC, "# Spec: The feature\n\n**Status:** ready-for-planner\n");
    commitAll("spec");
  });

  const plans = (role: string): Step => ({
    shell:
      role === "planner"
        ? [
            "mkdir -p docs/tickets/f/issues",
            `printf '${ticketText("First").replaceAll("\n", "\\n")}' > ${TICKET}`,
            setStatus(SPEC, "planned"),
            commit("f: tickets"),
          ].join(" && ")
        : "true",
  });

  it("plan writes the tickets there and names them in its pull request", async () => {
    expect(await plan({ ...options(plans), feature: "f" })).toMatchObject({ outcome: "done" });
    expect(said.join("\n")).toContain(`${TICKET}\`: 01: First`);
    expect(ticketPaths()).toEqual([SPEC]);
    expectOnlyTheSetFolder("sandcastle/f/plan");
  });

  it("answer puts the answer in the spec and resumes the plan", async () => {
    let asked = false;
    const act = (role: string): Step => {
      if (role !== "planner" || asked) return plans(role);
      asked = true;
      return { shell: ask(SPEC) };
    };
    await plan({ ...options(act), feature: "f" });
    const result = await answer({ ...options(act), ticket: "f", text: "Take B." });
    expect(result).toMatchObject({ resumed: true });
    expect(git(dir, "show", `sandcastle/f/plan:${SPEC}`)).toContain("Take B.");
    expect(git(dir, "show", `sandcastle/f/plan:${TICKET}`)).toContain("# 01: First");
    expect(ticketPaths()).toEqual([SPEC]);
    expectOnlyTheSetFolder("sandcastle/f/plan");
  });
});

describe("finish with a spec and tickets in docs/tickets", () => {
  useTicketsDirProject("docs/tickets", { featureBranch: "feature/{feature}" });

  it("names the spec and lists the tickets in the final pull request", async () => {
    addOldFolder();
    commitAll("base");
    git(dir, "switch", "-q", "-c", "feature/f");
    write(TICKET, ticketText("First", "done"));
    commitAll("work");
    git(dir, "push", "-q", "-u", "origin", "feature/f");
    await finish(options());
    expect(said.join("\n")).toContain(`Spec: \`${SPEC}\``);
    expect(said.join("\n")).toContain("01: First");
    expectOnlyTheSetFolder();
  });
});

describe("a tickets folder whose name Git reads as a pattern", () => {
  const folder = "docs/[tickets]";
  const path = `${folder}/f/issues/01-first.md`;
  // The pattern `docs/[tickets]` matches the folder `docs/t`.
  const other = "docs/t/f/issues/01-first.md";
  useTicketsDirProject(folder);

  /** From here on, every new checkout has a change in the file that the pattern also matches. */
  const changeOtherInNewCheckouts = (): void => {
    const hook = join(dir, ".git/hooks/post-checkout");
    write(".git/hooks/post-checkout", `#!/bin/sh\necho changed >> ${other}\n`);
    chmodSync(hook, 0o755);
  };

  const filesOfLastCommit = () =>
    git(dir, "show", "--format=", "--name-only", BRANCH).split("\n").filter(Boolean);

  beforeEach(() => {
    write(other, "other\n");
    commitAll("tickets");
  });

  it("answer commits the ticket's file and no other", async () => {
    await runOnce(() => ({ shell: ask(path) }));
    changeOtherInNewCheckouts();
    await answer({ ...options(), ticket: "f/01", text: "Take A.", noResume: true });
    expect(filesOfLastCommit()).toEqual([path]);
    expect(git(dir, "show", `${BRANCH}:${path}`)).toContain("Take A.");
  });

  it("setting a status commits the ticket's file and no other", () => {
    git(dir, "branch", BRANCH);
    const ticket = listTickets(dir, loadConfig(dir)).find((t) => t.id === "f/01");
    if (!ticket) throw new Error("the ticket is missing");
    changeOtherInNewCheckouts();
    commitStatus(dir, ticket, "done", "Set the status");
    expect(filesOfLastCommit()).toEqual([path]);
    expect(readFileSync(join(dir, path), "utf8")).toContain("ready-for-agent");
  });
});
