import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Ticket } from "./tickets.ts";

export interface RunDetails {
  projectDir: string;
  ticket: Ticket;
  baseBranch: string;
}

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
- Run the project's checks and tests and fix any failures before you commit.

## Finishing

1. In the ticket file, tick each acceptance criterion you met and change its status line to \`Status: done\`, keeping the line's existing format.
2. Commit the code and the ticket update together in one commit. The message starts with the ticket's title, lists the key decisions, lists the files changed and notes anything the reviewer should check. Follow any commit message convention the project's guidance describes.
3. Do not push, open a pull request or switch branches. Isengard does that after you finish.

## If you cannot finish

If you are blocked (missing context, a test you cannot fix, an external dependency such as a credential or a service), do not mark the ticket done. Change its status line to \`ready-for-human\`, add a \`## Comments\` section at the bottom of the ticket explaining what blocks you, and commit that.

When you have committed, output <promise>COMPLETE</promise>.
`;

export const ROLES: Record<string, string> = { implementer: IMPLEMENTER };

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
  const ticketText = readFileSync(join(projectDir, ticket.path), "utf8");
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
