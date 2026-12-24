# 01: Update a behind branch with Git, and route each merge before any agent check

**What to build:** the first slice of the new flow in `engine/src/merge.ts`: Isengard makes the merge commit itself with Git, and decides whether an agent is needed before it checks anything an agent needs. See the spec's "The flow", "Updating with Git" and "Quota and refusals", and ADR 0026.

After the refusals (unchanged, still first), the merge takes one of these routes:

- **Up to date**: merges with no check and no agent, as today.
- **A plan that is behind, with no conflict**: Isengard updates it with Git, pushes and merges. No check, no agent.
- **A conflict** (ticket or plan), **a behind ticket in a project with no `check`**, or **a merger's answered Question**: the merger runs as today. For a behind ticket with no `check`, Isengard also prints one line saying that setting `check` in `.isengard/config.json` lets it merge without an agent.
- **A behind ticket in a project with `check` set, with no conflict**: for now, the merger runs as today. Ticket 02 replaces this route.

Updating with Git:

- Isengard makes the merge commit from `git merge-tree --write-tree <old branch head> <fetched base commit>` and `git commit-tree`, with the old branch head as the first parent and the fetched `origin/<base>` commit as the second. No checkout, no worktree and no agent. A non-zero exit from `merge-tree` (a conflict) is known at once and sends the merge to the merger route.
- The commit message is `Merge <base> into <branch>`, with the `ticketKey` match in front when the project sets one (see `engine/src/core/ticket-key.ts` and how the merger's prompt gets `key`).
- Isengard pushes that exact commit by its id (`git push origin <sha>:refs/heads/<branch>`), then sets the local branch to it, and merges as today (`finishMerge`, so the draft and `--checked` handling stay). A rejected push ends `not-merged` and the local branch stays where it was.

Agent checks move to where an agent is known to be needed:

- `checkProvider` for the primary provider, the glossary check, the Docker check for the merger's provider, the Codex hold and the merger's quota check (`mergeClaimed` today runs them all when the branch is `behind`) run only on a route that starts the merger. On those routes all of this is known before anything starts, so the merge is refused as today, with no record.
- A route that needs no agent mounts no sign-in, checks no quota, takes no Codex hold and doesn't look at the shared glossary. It writes a ticket record and no run record.

Keep `merge.ts` from growing: put the Git update in a new module under `engine/src/adapters/` (it runs git), and the route decision, which needs no input or output, in `engine/src/core/` (see `engine/docs/coding-standards.md` and `docs/agents/lessons.md` on module placement). The existing `merge.ts` refusals, `runMerger`, `isPlainMerge` and the `look-again` comment stay as they are.

Covers stories 3, 4 (for a plan) and 8, 9 and 14 for the routes above, and 17 for a merge refused before it starts.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] A behind plan with no conflict is merged with no agent and no check: the pushed commit has the old head and the base commit as its parents, Git's own merge tree, and the message `Merge <base> into <branch>`
- [ ] With `ticketKey` set, the merge commit's message starts with the key
- [ ] A behind plan merges even when the primary provider can't run (`providerRefusal` refusing) and with a low quota, and writes no run record
- [ ] An up-to-date branch merges as today, with no agent
- [ ] A conflict, a behind ticket with no `check`, and an answered Question run the merger as today, and are refused up front, with no record, when the provider can't run or the quota is low (unless `--ignore-quota`)
- [ ] A behind ticket in a project with no `check` prints the line about `check`
- [ ] A rejected push of the Git-made commit ends `not-merged` with the local branch where it was
- [ ] Tests go through `merge()` in `engine/test/merge.test.ts` (new `describe` blocks, each under the 80-line limit), today's tests still pass with the new line, and `npm run check` passes in `engine/`

## Comments

- Decision: a behind ticket with `check` set keeps today's merger route in this ticket, so that each ticket ships working behaviour; ticket 02 switches it to the Git update and the check.
- Decision: for a plan that conflicts, the merger runs and no check follows, since the spec's table runs the check after a conflict only "for a ticket with `check` set".
- The spec notes that ticket 04 of `.scratch/codex-provider/` also changes `merge.ts`. That ticket is `done` on `main`, so nothing waits for it.
