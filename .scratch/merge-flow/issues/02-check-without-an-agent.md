# 02: Run the project's check on a Git-updated branch, with no agent

**What to build:** a behind ticket in a project with `check` set, with no conflict, is updated with Git (ticket 01) and checked by Isengard in a sandbox, then pushed and merged when the check passes. A failing check ends `not-merged` for now, with nothing pushed; ticket 03 adds the base check and the merger. See the spec's "The check without an agent", "Failures" and ADR 0016.

The check:

- Isengard sets the local ticket branch to the Git-made merge commit (it is not checked out anywhere: the refusals ensure that), and runs the existing `runProjectCheck` (`engine/src/adapters/check-fixup.ts`) in a sandbox on the ticket branch, made with `createReadySandbox` and the project's `setup` and `copyToWorktree`, with the same 20-minute limit for each command. It never runs on the host.
- No provider is needed: no sign-in is linked or mounted (`readyCommands`/`withSignInReady` in `engine/src/agents.ts` add those for a provider; leave them out), no quota is checked, no Codex hold is taken, and the shared glossary is not mounted or checked. With `docker`, Isengard still checks that the engine answers and the image exists (`engine/src/adapters/docker-ready.ts`; today `checkDocker` returns early with no provider).
- The sandbox's worktree is Isengard's own and was clean before. Whatever the check leaves in it (files, commits) is discarded when it closes, so it can't block the next merge.
- If the check passes, Isengard pushes the merge commit by its id, never the branch, so anything the check committed or changed is not pushed, and merges as in ticket 01.
- If the sandbox or `setup` fails, the merge ends `not-merged` with that reason. No agent starts.

When it fails, or stops:

- Nothing is pushed, and the local branch goes back where it was. The same holds for a stop (`isengard stop --now`, Ctrl-C) during the check.
- The ticket record gains an optional `merge` object (in `engine/src/records.ts`): `check` (the existing `CheckRecord`, with the output of failed commands) and `agent` (`false` here: whether the merger ran). Ticket 03 adds `baseCheck`. It is not the record's existing `check`, which says how the ticket's own check went.
- `reason` names the failed commands and says that the output is in `.isengard/runs.jsonl`. Output never reaches the pull request, a commit, the live status or `reason`.
- There is no run record, since no agent ran.

Put the new steps in modules of their own (`engine/src/adapters/` for what runs the sandbox, `engine/src/core/` for the reason text and the record shape), not in `merge.ts`.

Covers stories 4 and 5, and 15 and 16 for a check with no agent.

**Blocked by:** 01

**Status:** done

- [x] A behind ticket with a passing check is merged with no agent, even when the primary provider can't run; the pushed commit has both parents and Git's own tree, and a file the check wrote (or committed) is not in it
- [x] An up-to-date ticket with `check` set runs no check
- [x] A failing check pushes nothing, puts the local branch back, ends `not-merged`, and the ticket record's `merge.check` holds the failed commands with their output
- [x] The `reason` names the failed commands and `.isengard/runs.jsonl`, and holds none of the output (use output that never appears in the command text, as `docs/agents/lessons.md` says)
- [x] A failing `setup` ends `not-merged` with that reason and starts no agent
- [x] A stop during the check ends `not-merged` with the local branch back where it was
- [x] A second merge after a failed check is not blocked by anything the check left behind
- [x] Tests go through `merge()` in `engine/test/merge.test.ts` with its real Git repositories and fake sandbox, and `npm run check` passes in `engine/`

## Comments

- Decision: the record schema version stays 10. `merge` is an optional addition and the spec asks for no bump; the README's records section (ticket 12) describes the field.
- Decision: until ticket 03 lands, a failed check ends `not-merged` at once. That is already the spec's end state when the check still fails, so nothing shipped here is undone later.
- Decision: a behind ticket with `check` set and no conflict takes a new `check` route in `core/merge-route.ts`. The sandbox, check and push live in `engine/src/adapters/merge-check.ts`; the record shape (`MergeRecord`) and the reason texts in `engine/src/core/merge-check.ts`. `updateWithGit` is split into `makeMergeCommit` and `pushMergeCommit`.
- Decision: the check's sandbox is built by a new `buildSandboxWithoutAgent` in `agents.ts`: no options at all, so no sign-in, credentials, shell setting or glossary mount. With `docker`, a new `checkDockerWithoutAgent` checks the engine and the image (not the token) up front, refusing with no record, as the merger's Docker check does.
- Decision: before the sandbox closes, Isengard resets and cleans its worktree (so Sandcastle doesn't keep it as dirty), and then `restoreBranch` puts the local branch back on the old head and force-removes any worktree left. On a pass, the merge commit is pushed by its id and only then becomes the local branch.
- Decision: when the sandbox or `setup` fails, `reason` holds only the first line of the error (which names the failed `setup` command), so `setup`'s output doesn't reach it either; the whole error is logged to the console.
- For the reviewer: tests use `noSandbox()`. The check has not been tried with a real `bwrap` or `docker` sandbox: try one behind ticket with a passing and a failing `check` on a throwaway project, and see that the sandbox's commands find `PATH` with no options.
