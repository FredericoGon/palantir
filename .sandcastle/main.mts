import { run, claudeCode } from "@ai-hero/sandcastle";
import { bwrap } from "@ai-hero/sandcastle/sandboxes/bwrap";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// TEMPORARY: copied from an existing project to bootstrap Isengard v1 (ticket 01).
// Deleted in ticket 09, when palantir switches to running its tickets with Isengard.
//
// One branch and one pull request per ticket.
//
// Tickets live in .scratch/<feature>/issues/<NN>-<slug>.md (see
// docs/agents/issue-tracker.md). A ticket is picked up when:
//   - its status line says `ready-for-agent`
//   - every ticket in its `Blocked by:` line is `done` on main, i.e. the
//     blocker's PR has been merged
//   - it has no branch yet, locally or on origin (otherwise its PR is
//     already open or in progress)
//
// Each ticket runs on its own branch, sandcastle/<feature>/<NN>-<slug>,
// cut from main. When the agent commits, the branch is pushed and a PR is
// opened against main for review. Blocked tickets wait until their blockers'
// PRs are merged, so re-run this after merging to pick up the next ones.
//
// Run:      npx tsx .sandcastle/main.mts
// Preview:  npx tsx .sandcastle/main.mts --dry-run   (lists ready tickets, changes nothing)

const BASE_BRANCH = "main";
const SCRATCH_DIR = ".scratch";
const DRY_RUN = process.argv.includes("--dry-run");

interface Ticket {
  feature: string;
  number: string;
  name: string; // "<NN>-<slug>"
  path: string;
  title: string;
  status: string;
  blockedBy: string[];
  branch: string;
}

const git = (...args: string[]): string =>
  execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

// Matches `**Status:** x` (the /to-tickets template) as well as `Status: x`.
function readField(text: string, name: string): string | undefined {
  const match = text.match(
    new RegExp(`^\\*{0,2}${name}:\\*{0,2}[ \\t]*(.*)$`, "im"),
  );
  return match?.[1].replace(/\*/g, "").trim();
}

// "None (can start immediately)" -> []; "01, 03: Swipe deck" -> ["01", "03"].
function parseBlockedBy(value: string | undefined): string[] {
  if (!value || /^none\b/i.test(value)) return [];
  return [...value.matchAll(/\b(\d{1,3})\b/g)].map((m) => m[1].padStart(2, "0"));
}

function loadTickets(): Ticket[] {
  if (!existsSync(SCRATCH_DIR)) return [];
  const tickets: Ticket[] = [];
  for (const feature of readdirSync(SCRATCH_DIR).sort()) {
    const issuesDir = join(SCRATCH_DIR, feature, "issues");
    if (!existsSync(issuesDir)) continue;
    for (const file of readdirSync(issuesDir).sort()) {
      const match = file.match(/^(\d+)-.+\.md$/);
      if (!match) continue;
      const path = join(issuesDir, file);
      const text = readFileSync(path, "utf8");
      const name = file.replace(/\.md$/, "");
      tickets.push({
        feature,
        number: match[1].padStart(2, "0"),
        name,
        path,
        title: text.match(/^#\s+(.+)$/m)?.[1].trim() ?? name,
        status: readField(text, "Status")?.split(/\s/)[0].toLowerCase() ?? "",
        blockedBy: parseBlockedBy(readField(text, "Blocked by")),
        branch: `sandcastle/${feature}/${name}`,
      });
    }
  }
  return tickets;
}

function branchExists(branch: string): boolean {
  try {
    git("rev-parse", "--verify", "--quiet", `refs/heads/${branch}`);
    return true;
  } catch {}
  try {
    return git("ls-remote", "--heads", "origin", branch) !== "";
  } catch {
    return false;
  }
}

function readyTickets(all: Ticket[]): Ticket[] {
  return all.filter((ticket) => {
    if (ticket.status !== "ready-for-agent") return false;
    const blockersDone = ticket.blockedBy.every((num) => {
      const blocker = all.find((t) => t.feature === ticket.feature && t.number === num);
      if (!blocker) console.warn(`${ticket.path}: blocker ${num} not found, treating as not done`);
      return blocker?.status === "done";
    });
    if (!blockersDone) return false;
    if (branchExists(ticket.branch)) {
      console.log(`Skipping ${ticket.path}: branch ${ticket.branch} already exists (PR open or in progress)`);
      return false;
    }
    return true;
  });
}

function openPullRequest(ticket: Ticket): void {
  git("push", "-u", "origin", ticket.branch);
  const finalStatus =
    readField(git("show", `${ticket.branch}:${ticket.path}`), "Status")?.split(/\s/)[0] ?? "";
  const blocked = finalStatus !== "done";
  const body = [
    `Implements \`${ticket.path}\`.`,
    "",
    blocked
      ? "**The agent could not finish this ticket.** It set the status to `" +
        finalStatus +
        "` and explained why under `## Comments` in the ticket file."
      : "The agent marked the ticket done. Review the code and the ticket's ticked acceptance criteria.",
    "",
    `Opened by Sandcastle from branch \`${ticket.branch}\`.`,
  ].join("\n");
  const args = [
    "pr", "create",
    "--base", BASE_BRANCH,
    "--head", ticket.branch,
    "--title", `${ticket.feature}: ${ticket.title}`,
    "--body", body,
  ];
  if (blocked) args.push("--draft");
  const url = execFileSync("gh", args, { encoding: "utf8" }).trim();
  console.log(`${blocked ? "Draft PR (blocked)" : "PR"} opened: ${url}`);
}

const tickets = readyTickets(loadTickets());
console.log(
  tickets.length === 0
    ? "No ready tickets."
    : `Ready tickets:\n${tickets.map((t) => `  ${t.path} -> ${t.branch}`).join("\n")}`,
);

if (!DRY_RUN && tickets.length > 0) {
  const current = git("branch", "--show-current");
  if (current !== BASE_BRANCH) {
    throw new Error(`Check out ${BASE_BRANCH} first (on ${current}). Ticket branches are cut from it.`);
  }
  if (git("status", "--porcelain", "--untracked-files=no") !== "") {
    throw new Error(`Commit or stash your changes first. Ticket branches are cut from ${BASE_BRANCH} as it is committed.`);
  }

  for (const ticket of tickets) {
    console.log(`\n=== ${ticket.path} on ${ticket.branch}`);
    try {
      const result = await run({
        // Prefix for log output and log file names.
        name: `${ticket.feature}-${ticket.number}`,
        sandbox: bwrap(),
        // Claude Code CLI inside the sandbox, using CLAUDE_CODE_OAUTH_TOKEN
        // from .sandcastle/.env. "opus" for harder tickets, "haiku" for speed.
        agent: claudeCode("sonnet"),
        promptFile: "./.sandcastle/prompt.md",
        promptArgs: { TICKET_PATH: ticket.path, FEATURE: ticket.feature },
        // One ticket per run; the agent signals completion when it has committed.
        maxIterations: 1,
        // Commits land on this ticket's own branch, never on main.
        branchStrategy: { type: "branch", branch: ticket.branch },
        // The repo root only holds Sandcastle for this script; the Isengard
        // package (once ticket 02 creates it) has its own dependencies.
        hooks: {
          sandbox: {
            onSandboxReady: [
              { command: "npm install && if [ -f engine/package.json ]; then npm --prefix engine install; fi" },
            ],
          },
        },
      });

      if (result.commits.length === 0) {
        console.log(
          `No commits for ${ticket.path}; nothing to push. To retry it, delete the empty branch: git branch -D ${ticket.branch}`,
        );
        continue;
      }
      openPullRequest(ticket);
    } catch (error) {
      console.error(`Ticket ${ticket.path} failed:`, error);
    }
  }
}
