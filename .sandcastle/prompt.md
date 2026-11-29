# Context

You are working on ticket `{{TICKET_PATH}}`, on branch `{{SOURCE_BRANCH}}` (cut from `{{TARGET_BRANCH}}`).
This branch becomes a pull request that a human reviews. Everything you commit here lands in that PR.

## The ticket

!`cat {{TICKET_PATH}}`

## The feature spec

!`cat .scratch/{{FEATURE}}/spec.md 2>/dev/null || echo "(no spec.md for this feature)"`

## Project docs

Read these before writing code, if they exist: `CLAUDE.md`, `CONTEXT.md`, `docs/adr/`, `docs/agents/`, and the README of any package you touch.
Use the vocabulary from `CONTEXT.md`. If your change would contradict an ADR, stop and say so in the ticket instead.

# Task

Implement **only this ticket**. Other tickets in `.scratch/` get their own branches and PRs; don't touch them.

## Workflow

1. **Explore**: read the ticket and spec above, then the relevant source files and tests.
2. **Plan**: decide what to change. Keep the change as small as the ticket allows.
3. **Execute**: red, green, refactor where there's a testable seam: write a failing test, then make it pass.
4. **Verify**: find the project's checks (the `scripts` in the `package.json` of each package you touched, such as typecheck, lint and test) and run them. If the package doesn't exist yet because this ticket creates it, add those scripts as part of the ticket. Fix failures before committing.
5. **Update the ticket**: in `{{TICKET_PATH}}`, tick the acceptance criteria you met and change the status line to `**Status:** done`.
6. **Commit**: one commit containing the code and the ticket update. The message must:
   - start with the ticket title
   - list the key decisions you made
   - list the files changed
   - note anything the reviewer should check

Do not push, open a PR, or switch branches. The runner does that after you finish.

## If you are blocked

If you can't finish (missing context, a test you can't fix, an external dependency such as a credential or a service that has to be set up first), don't mark the ticket done. Instead, change the status line to `**Status:** ready-for-human`, add a `## Comments` section at the bottom of the ticket explaining what's blocking you, and commit that.

## Rules

- No commented-out code or TODO comments in committed code.
- Palantír's UI (`server.mjs`, `index.html`) must keep zero runtime dependencies.
- Don't edit `.sandcastle/`, `.env` files, or other tickets.

# Done

After committing, output the completion signal:

<promise>COMPLETE</promise>
