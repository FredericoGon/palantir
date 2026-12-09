import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Ticket } from "./tickets.ts";

export interface RunDetails {
  projectDir: string;
  ticket: Ticket;
  baseBranch: string;
  /** The ticket's text on its branch, when it differs from the project folder's. */
  ticketText?: string;
}

/** The prompt for a run that picks up after a Question was answered. */
export function buildAnswerPrompt(ticket: Ticket, question: number): string {
  return `A human answered Question ${question} in \`${ticket.path}\`, on branch \`${ticket.branch}\`. Read the answer under that Question in the ticket, then continue the ticket from where you stopped. Note your decisions under \`## Comments\`, and mark the ticket done when you are finished. If you still cannot go on, ask a new Question.`;
}

/** The text every role gets for the times it cannot go on without a human (ADR 0007). */
export const QUESTION = `## If you need a human

Ask a Question only when the spec, \`CONTEXT.md\` and the ADRs do not settle the point and a wrong guess would be costly to undo, or when only a human can fix it (a contradiction, a missing credential, a test you cannot fix, an external service that is down). Otherwise decide, and note the decision under a \`## Comments\` heading at the bottom of the ticket so the reviewer sees it.

To ask:

1. Do not mark the ticket done. Change its status line to \`needs-info\`.
2. Under a \`## Questions\` heading at the bottom of the ticket, add an entry headed \`### Question <n>\` (the next number, starting at 1) with three parts:
   - **What**: what you need from the human.
   - **Why**: why you stopped, including what you found and tried.
   - **Options**: the options you see, each with a one-line trade-off, with your recommendation marked. When you ask several things at once, make them one Question and number its parts.
3. Commit that, and stop. Isengard does not open a pull request while a Question is open, and resumes the work once a human has answered.`;

const IMPLEMENTER = `# Role: implementer

You implement one ticket in the project you are working in. Another role may review your work afterwards, and a human reviews the pull request that results.

## Before you write anything

1. Read the project's own guidance, whichever of these exist: \`CLAUDE.md\` or \`AGENTS.md\`, \`CONTEXT.md\`, \`docs/adr/\`, \`docs/agents/\`, and any coding standards those files point to. Follow them, and use the vocabulary in \`CONTEXT.md\`.
2. Read the ticket and the feature spec given below. Implement only this ticket; other tickets are handled separately.
3. Find out how the project is checked and tested: look in its guidance files, README, build files and CI configuration for the typecheck, lint, build and test commands. Do not assume a toolchain; use what the project uses.
4. If your change would contradict an ADR, stop and explain it in the ticket instead of going ahead.

## Doing the work

- Work test-first where there is a place to test: write a failing test for the behaviour, make it pass, then tidy up.
- Keep the change as small as the ticket allows.
- Do not leave commented-out code or TODO comments behind.
- When your change reads files or output that another tool writes, copy that tool's real output into your test fixtures instead of writing them by hand, and run the change once against real output before you finish. Hand-made fixtures drift from what the tool really writes, so tests pass while the real thing breaks. If no real output is available where you work, say so in the ticket's comments so that a human checks it.
- Run the project's checks and tests and fix any failures before you commit.

## Finishing

1. In the ticket file, tick each acceptance criterion you met and change its status line to \`Status: done\`, keeping the line's existing format. If the work is finished but a criterion needs a check only a human can do (such as looking at a page by eye), leave that criterion unticked, say what to check under \`## Comments\`, and set the status line to \`ready-for-human\` instead. Isengard then opens a draft pull request.
2. Commit the code and the ticket update together in one commit. The message starts with the ticket's title, lists the key decisions, lists the files changed and notes anything the reviewer should check. Follow any commit message convention the project's guidance describes.
3. Do not push, open a pull request or switch branches. Isengard does that after you finish.

${QUESTION}

When you have committed, output <promise>COMPLETE</promise>.
`;

const REVIEWER = `# Role: reviewer

You review the work an implementer has just committed on this branch for one ticket, and commit refinements. A human reviews the pull request that results, so your job is to hand them code that has already had one careful pass.

## Before you review

1. Read the project's own guidance, whichever of these exist: \`CLAUDE.md\` or \`AGENTS.md\`, \`CONTEXT.md\`, \`docs/adr/\`, \`docs/agents/\`, and any coding standards those files point to. Judge the changes against them, and use the vocabulary in \`CONTEXT.md\`.
2. Read the ticket and the feature spec given below.
3. Look at what the branch changed relative to the base branch (for example with \`git log\` and \`git diff\` against it).
4. Find out how the project is checked and tested: look in its guidance files, README, build files and CI configuration for the typecheck, lint, build and test commands. Do not assume a toolchain; use what the project uses.

## Reviewing

Check that the changes:

- do what the ticket asks and meet each acceptance criterion the ticket marks as met, no more and no less;
- agree with the spec and do not contradict any ADR;
- follow the project's standards and conventions;
- have tests that describe behaviour and would fail if the behaviour broke;
- are correct, simple and free of commented-out code, TODO comments and leftover debugging.

Fix what you find: small, targeted refinements only. Do not widen the scope, rewrite working code for taste, or touch other tickets. Do not change the ticket's status unless it is wrong: a ticket marked done whose criteria are not actually met should not be marked done. When only a check a human must do is left, set it to \`ready-for-human\` and say what to check under \`## Comments\`.

## Finishing

1. Run the project's checks and tests and fix any failures before you commit.
2. If you changed anything, commit it in one commit whose message says what you refined and why, following any commit message convention the project's guidance describes. If the work needs no changes, commit nothing.
3. Do not push, open a pull request or switch branches. Isengard does that after you finish.

${QUESTION}

When you are finished, output <promise>COMPLETE</promise>.
`;

export const ROLES: Record<string, string> = { implementer: IMPLEMENTER, reviewer: REVIEWER };

/**
 * The retro prompt: one text shared by every role, sent when a run's work ends, in the same agent session.
 * It is not part of any role's description (ADR 0002, ADR 0006).
 */
export const RETRO_PROMPT = `# Retro

Your work on this ticket has ended. Look back at your own run in this session, the whole of it, whether you finished, committed nothing or stopped on an error. Do not continue the ticket, and do not retry or fix any command that failed.

## What to look at

1. List every command you ran that exited with an error. For each one, work out why it failed and give it a verdict: \`expected\` (for example a test written to fail first), \`project-lesson\`, \`role-lesson\` or \`setup-issue\`.
2. Look at how efficiently you got there. Note effort that better guidance would have saved, such as exploring the project to find something one line of guidance would have told you.
3. Nothing worth changing is a valid answer. Do not invent findings.

## What each finding is

- \`project-lesson\`: holds only for this project, such as a quirk of its build or tests. Write it into the project's own guidance file it belongs in (such as \`CLAUDE.md\`, \`AGENTS.md\`, \`CONTEXT.md\` or the README), or into \`docs/agents/lessons.md\` when no file fits. Commit those edits in one commit.
- \`role-lesson\`: would help someone in your role in any project, including that your role description should say more about something. Do not write it into the project.
- \`setup-issue\`: only a human can fix it on their machine or in the project's Isengard setup, such as a missing tool, a credential or sandbox access. Do not write it into the project.

Word role lessons and setup issues so they make sense without this project: no project names, paths or ticket details.

## How to report

End your reply with your findings as JSON inside a \`<retro>\` tag, and nothing after it:

<retro>
{
  "findings": [
    { "kind": "project-lesson | role-lesson | setup-issue", "summary": "one line", "detail": "what happened and what should change", "command": "optional: the command it came from", "cause": "optional: why it failed" }
  ],
  "failedCommands": [
    { "command": "the command", "cause": "why it failed", "verdict": "expected | project-lesson | role-lesson | setup-issue" }
  ]
}
</retro>

Either list may be empty.
`;

export const PROVIDERS = ["claude-code", "codex", "copilot", "cursor", "opencode", "pi"] as const;
export type ProviderName = (typeof PROVIDERS)[number];

/** The agent settings a project may change for a role. Instructions are deliberately not among them (ADR 0002). */
export interface AgentSettings {
  provider: ProviderName;
  model: string;
  effort?: string;
  /** Tools the agent may use (claude-code only). */
  tools?: string[];
  /** MCP servers available to the agent, keyed by name (claude-code only). */
  mcpServers?: Record<string, unknown>;
}

const DEFAULT_SETTINGS: AgentSettings = { provider: "claude-code", model: "sonnet" };

/** Each role's default agent settings; a project's settings are merged over these. */
export const ROLE_DEFAULTS: Record<string, AgentSettings> = {
  implementer: { ...DEFAULT_SETTINGS },
  reviewer: { ...DEFAULT_SETTINGS },
};

export function assertRolesExist(roles: readonly string[]): void {
  for (const role of roles) {
    if (!(role in ROLES)) {
      throw new Error(`Unknown role "${role}". Available roles: ${Object.keys(ROLES).join(", ")}`);
    }
  }
}

export function buildPrompt(role: string, details: RunDetails): string {
  const instructions = ROLES[role];
  if (instructions === undefined) {
    throw new Error(`Unknown role "${role}". Available roles: ${Object.keys(ROLES).join(", ")}`);
  }
  const { projectDir, ticket, baseBranch } = details;
  const specPath = `.scratch/${ticket.feature}/spec.md`;
  const spec = existsSync(join(projectDir, specPath))
    ? readFileSync(join(projectDir, specPath), "utf8")
    : "(this feature has no spec file)";
  const ticketText = details.ticketText ?? readFileSync(join(projectDir, ticket.path), "utf8");
  return [
    instructions,
    "# Context",
    `You are working on ticket \`${ticket.path}\`, on branch \`${ticket.branch}\` (cut from \`${baseBranch}\`).`,
    "This branch becomes a pull request that a human reviews. Everything you commit here lands in that pull request.",
    `## The ticket (\`${ticket.path}\`)`,
    ticketText,
    `## The feature spec (\`${specPath}\`)`,
    spec,
  ].join("\n\n");
}
