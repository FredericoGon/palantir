# 03: Ticket key in commit messages, with a warning when one misses it

**What to build:** when a ticket has a key (ticket 02), every role is told to start each commit message with `<key>: `, Isengard's own answer commit carries it, and Isengard warns about agent commits that miss it. See part 2 of `.scratch/first-trial-fixes/spec.md`.

- **Prompts:** when there is a key, the Context part of every role's prompt says to start every commit message on the branch with `<key>: `, retro commits included. That covers the pipeline roles and the planner (`buildPrompt` in `engine/src/roles.ts`), check fix-ups and resumed runs that build their prompt there, the merger (`engine/src/merge.ts`) and the fixer (`engine/src/adapters/fix-run.ts`). Without a key, or when the pattern does not match, the prompts are unchanged.
- **Role files:** `engine/roles/implementer.md` ("Done when", step 2) and `engine/roles/planner.md` (step 6) say that when the Context asks for a prefix, it comes before the title they already ask for.
- **Answer commit:** the commit `isengard answer` makes (`Answer question <n> on <id>`, in `engine/src/answer.ts`) starts with `<key>: ` when the ticket or spec has a key.
- **Warning:** after each role and its retro, Isengard prints one warning naming the new commits (short sha and subject) that do not start with `<key>: `. Merge commits don't count, and neither do commits the merger brought in from the base. It never changes a commit or the ticket's outcome. This holds for pipeline roles, check fix-ups, the planner, the merger and the fixer. Put the check of a message in `engine/src/core/` and the reading of commit subjects with git in `engine/src/adapters/`.
- **Docs:** `engine/README.md`, under `ticketKey`, adds the commit prefix and the warning.

Covers stories 2 (commits) and 3.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] With a key, the prompt of a pipeline role, the planner, the merger and the fixer tells the agent to start every commit message, retro commits included, with `<key>: `
- [ ] Without `ticketKey`, or when it does not match, every prompt is unchanged
- [ ] `engine/roles/implementer.md` and `engine/roles/planner.md` say the prefix comes before the title they ask for
- [ ] The answer commit starts with `<key>: ` when there is a key, and is unchanged otherwise
- [ ] A role whose commit misses the prefix gets one warning naming that commit; the ticket's outcome and its commits are the same as without the warning; merge commits are not named
- [ ] `engine/README.md` documents the prefix and the warning
- [ ] Tests cover each case above through the commands (`run`, `plan`, `answer`, `merge`, `fix`) with fake agents and a fake publisher; `npm run check` in `engine/` passes

## Comments

- Read `docs/agents/lessons.md` first, especially the entries on `runTicket`'s lint limits and on `merge.test.ts` and `fix.test.ts`.
- Decision: the warning comes once per run, after its retro, covering the run's and the retro's commits together, as the spec says "after each role and its retro". A role with no offending commit prints nothing.
- Decision: the merger and the fixer get the same Context line, as the spec says "every role". If the merger's own merge of the base is a merge commit, it is left out as a merge commit.
