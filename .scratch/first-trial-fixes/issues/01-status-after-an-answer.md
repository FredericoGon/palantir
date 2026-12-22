# 01: Tell a resumed agent that Isengard changed the status line

**What to build:** after a human answers a Question, the resumed agent sets the final status whatever the status line says now, so the run that follows the answer opens the pull request. See part 1 of `.scratch/first-trial-fixes/spec.md`.

- **Cause:** recording an answer sets the status from `needs-info` back to `ready-for-agent` for a ticket, or to `ready-for-planner` for a spec (`withAnswer` in `engine/src/tickets.ts`, called from `engine/src/answer.ts`). The resumed agent still remembers `needs-info` and replaced that exact text, which matched nothing.
- **Prompt:** `buildAnswerPrompt` in `engine/src/roles.ts` says that Isengard changed the status line when it recorded the answer, names the value it has now (`ready-for-agent` for a ticket, `ready-for-planner` for a spec), and tells the agent to set the final status whatever the current value is, then read the line back. For a ticket the final status is `done` (or `ready-for-human`, as `engine/roles/implementer.md` already allows); for a plan it is the spec's `planned`.
- **Role file:** `engine/roles/implementer.md`, "Done when", says the same in general: set the status line whatever its current value, then read it back to check it.
- Isengard still never sets `done` itself.

Covers story 1.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Size:** small

- [ ] A resumed ticket run's prompt names the ticket's current status (`ready-for-agent`) and the final one (`done`), and says to set it whatever the line says and read it back
- [ ] A resumed plan run's prompt names the spec's current status (`ready-for-planner`) and `planned`, with the same instruction
- [ ] `engine/roles/implementer.md`, "Done when", tells the agent to set the status line whatever its current value and then check it
- [ ] Isengard does not write `done` anywhere itself
- [ ] Tests cover both prompts through a resumed run with a fake agent (as in `engine/test/questions.test.ts` or `engine/test/answer.test.ts`); `npm run check` in `engine/` passes

## Comments

- Read `docs/agents/lessons.md` before you start.
- The current value can be named from the same constants `answer.ts` passes to `withAnswer`, so the prompt and the file never disagree.
