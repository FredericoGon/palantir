# 04: `isengard fix` with a note: pushed and summarised

**What to build:** the first end-to-end fix, driven by the developer's note alone. `isengard fix <ticket> --note "<text>"` (or `--note-file <path>`) runs the fixer on the ticket branch, then its retro and the project's check, pushes, posts one summary comment, and the ticket is awaiting review again as `fixed`. See the spec's "The command", "Refusals", "The run", "The report", "Endings" (the first two rows) and "Records and ticket states", and ADR 0018. GitHub comments come in ticket 10, the check-failed endings in ticket 06, putting the branch back in ticket 05 and Questions in ticket 12.

**The command** (`engine/src/cli.ts`, usage text, `engine/README.md`):

```
isengard fix <ticket> [--note "<text>" | --note-file <path>] [--ignore-quota]
```

- `<ticket>` takes the same forms as `isengard merge`. A plan is refused: "Plans can't be fixed yet." A kept branch is refused, pointing at `isengard retry`.
- `--note` and `--note-file` together are refused. An empty or whitespace-only note counts as no note. `--note-file` is read before anything else happens, and Isengard never deletes it.

**Refusals**, in this order, all before a sandbox is made, each starting no agent and writing no record:

1. The ticket doesn't exist, is a plan, or has a kept branch.
2. It has an open Question; the message points at `isengard answer`.
3. It has no open pull request, its branch isn't on origin, or origin's branch isn't at the pull request's head (shared rule, ticket 01).
4. Its local branch has commits origin lacks: "Push them or delete the branch." A missing local branch is created from origin's, and one that is behind is fast-forwarded (ticket 01).
5. The branch is checked out in a worktree that isn't Sandcastle's, or in a Sandcastle worktree with uncommitted changes (ticket 01).
6. There is nothing to fix. Until comments are read (ticket 10), that is: no note and the ticket is not `check-failed`.
7. The fixer has no model for the ticket's provider (ticket 03), naming the setting to add, or the provider's quota is too low (ADR 0014), unless `--ignore-quota` is given.

**The run**: `fix()` follows `merge()`. It takes the claim (ADR 0013) with a session started by `fix` (a claim held by another session refuses it, as for other commands), fetches, applies the refusals, writes live status for Palantír with the role `fixer`, and runs one agent in a sandbox on the ticket branch.

- A fresh agent session; never the implementer's.
- The ticket's provider, or the primary provider with the usual stale reason when that one is no longer listed. `latestTicketProvider` in `engine/src/records.ts` ignores fixer runs, as it does the merger's.
- The prompt: the ticket, the spec, the branch's diff against the base, and the note under its own heading with the label `N`.
- Then the retro, as for every role. After a fix its prompt also says not to quote the note in a lesson, because lessons it commits are pushed with the branch. A retro that fails never fails the fix. Then the project's check with its single check fix-up (ticket 02) when the fixer committed. No reviewer runs. No commits means no check (the `check-failed` exception is ticket 06's).

**The report**: parse the fixer's structured report (format in ticket 03). If a label is missing or the report can't be parsed, ask the same session for it once. A check fix-up doesn't write one.

**The summary comment**, built by Isengard from the report: the note's entry headed "From the developer's note" with the fixer's explanation, never the note's text; the check's result; the hidden marker (ticket 01). If any line of the note of 20 characters or more appears word for word in an entry, that entry's explanation is replaced by "Done as asked in the note." No replies in threads; threads are never resolved.

**Endings** in this ticket:

| Ending | Branch | Pull request | Outcome |
|---|---|---|---|
| Check passes, or no check | pushed | summary | `fixed` |
| No code change needed | pushed if the retro committed a lesson | summary | `fixed` |

Order: push, then the comment. Never force-push. Once the push has succeeded the fix has happened: a failure to comment is a warning in the output and the record, with the summary's text kept in the run's log. Any other ending (the agent fails, the report is still incomplete after asking once, a push is rejected, or the fixer asks a Question, until ticket 12) pushes nothing and is recorded `not-fixed` with its `reason`; ticket 05 puts the branch back.

**Records and states** (`engine/src/records.ts`, `engine/src/overview.ts`, `engine/src/tickets.ts`):

- `RECORD_SCHEMA_VERSION` 9 → 10. `TicketOutcome` gains `fixed` and `not-fixed` (separate from the check's own `fixed` result); `StartedBy` gains `fix`.
- A ticket record written by a fix has a `fix` object: the note, the report, the starting commit, the summary comment's URL and any warnings (ticket 10 adds the labelled comments). Older records have none and stay readable.
- `isengard tickets` derives a ticket's state from its latest record that isn't `not-fixed`. After `fixed` the state is `awaiting-review`, with `lastFix: { outcome: "fixed", reason: null, failedRef: null }`. `TICKETS_SCHEMA_VERSION` 6 → 7. The note never appears in `isengard tickets`.
- `isengard run` and the watch skip a `fixed` ticket as awaiting review, and never start a fix.
- `isengard merge` accepts a `fixed` ticket under its usual rules.

Covers stories 1 (on the same branch and pull request), 2, 3, 5 (`done`, `ready-for-human`, `look-again`), 7, 8, 9, 10, 17, 18, 20, 21, 23, 24, 27 and 40.

**Blocked by:** 01, 02, 03

**Status:** done

- [x] `isengard fix <ticket> --note "<text>"` and `--note-file <path>` run the fixer on the ticket branch; both together are refused; an empty note counts as none; the note file is read first and not deleted
- [x] Each refusal 1 to 7 is given, in order, with its message, before any sandbox is made, and `--ignore-quota` lifts only the quota part of rule 7
- [x] A missing local branch is created from origin's and one that is behind is fast-forwarded before the run
- [x] The fix takes the project's claim with a session started by `fix`, writes live status with the role `fixer`, and runs on the ticket's provider (the primary, with a stale reason, when that one is no longer listed)
- [x] The prompt holds the ticket, the spec, the diff against the base and the note labelled `N`; the session is fresh
- [x] The retro runs, then the check and its single fix-up when the fixer committed; no reviewer runs
- [x] A missing report entry is asked for once in the same session; a still incomplete report ends `not-fixed` with nothing pushed
- [x] With the check passing or no check, the commits are pushed (never forced), one summary comment with the marker is posted, and the outcome is `fixed`; with no code change, the summary is posted and the outcome is `fixed`, and a lesson the retro committed is pushed
- [x] The retro's prompt after a fix says not to quote the note; a failing retro leaves the outcome as it was
- [x] A Question from the fixer ends `not-fixed`, with a reason saying the fixer can't ask yet, and nothing pushed
- [x] A failing comment after a successful push leaves the outcome `fixed`, with a warning in the output and the record and the summary's text in the run's log
- [x] The note appears in no commit Isengard makes, in no summary comment and not in `isengard tickets`, also when the fake agent quotes it in its report (a line of 20 characters or more becomes "Done as asked in the note.")
- [x] Records are schema 10 with `fixed`, `not-fixed`, `startedBy: "fix"` and the `fix` object; schema 9 records still read
- [x] `isengard tickets --json` is schema 7 and reports a fixed ticket as `awaiting-review` with `lastFix`; `isengard merge` accepts it; `latestTicketProvider` ignores fixer runs
- [x] The usage text and `engine/README.md` describe the command, its refusals, the outcomes and the record and tickets schema changes
- [x] Tests in a new `engine/test/fix.test.ts`, with fake agents, the fake publisher, local bare remotes and no sandbox, cover every refusal (checking no agent started), a note-only fix on a `done`, a `ready-for-human` and a `look-again` ticket, a no-change fix (with and without a lesson from the retro), a failing retro, a Question, the report (complete, completed on asking, still incomplete), the failing comment, and the note never leaking

## Comments

- Decision: rule 6 is narrowed here to "no note and not `check-failed`", as the spec's "Delivery order" asks ("Until comments are read, `isengard fix` without a note is refused unless the ticket is `check-failed`"). Ticket 06 makes the bare `check-failed` fix work; until then such a fix passes refusal 6 and runs without `K`.
- Decision: the `not-fixed` outcome and the "latest record that isn't `not-fixed`" rule land here, because this ticket already writes `not-fixed` when a fix fails; ticket 05 adds putting the branch back, the failed-branch ref and `lastFix` for unsuccessful fixes.
- Decision: `lastFix` is on every ticket entry, `null` when the ticket's latest fix record is none, like `commitsAhead`.
- The spec's "Draft" rule (out of draft, or into draft) only arises on `check-failed` tickets and when the check still fails; both are ticket 06's. A `ready-for-human` pull request is already a draft and stays one here.
- This is the largest ticket of the feature. Everything it shares with the merger and the pipeline is split out in 01 to 03 so that what is left is the command and its endings.
- Implementer: the code is in `engine/src/adapters/fix.ts` (the command and its endings), `fix-refusals.ts` (refusals and the note), `fix-run.ts` (the sandbox run, report, retro and check) and `engine/src/core/fix-report.ts` (parsing the report and building the summary), because new modules can't go directly in `engine/src`. `fix.ts` is also where `cli.ts` gets `readNote`.
- Implementer: `latestTicketProvider` gained an optional `ticketId`, since "the ticket's provider" is that ticket's latest non-merger, non-fixer run; without it, it is still the project's latest, as `isengard run`'s suggestion needs.
- Implementer: `commentOnPullRequest` now resolves to the comment's URL when the publisher knows it (`gh pr comment` prints it); its type is `Promise<unknown>` so that the existing fakes, which resolve to nothing, stay valid. The URL parsing has only been run against the fake: a human should check on a real pull request that `summaryComment` in the record holds the comment's link.
- Implementer: every ending that isn't `fixed` puts the local branch back on the starting commit (as the merger does) without a failed-branch ref; ticket 05 adds keeping the commits in a ref. A check that still fails after its fix-up ends `not-fixed` here (nothing pushed), until ticket 06 makes it `check-failed`. A Question from the fixer, or from its check fix-up, ends `not-fixed` too.
- Implementer: the run record of the fixer has `start: "new"`, with `startReason` when the ticket's provider was no longer listed. The report request and the check fix-up resume the fixer's session; a fix-up that can't resume starts fresh with the fix-up prompt, and has no retro of its own (its record says so).
- Implementer: rule 3 on a branch deleted on `origin` needed an extra step: a fetch of a missing ref fails and leaves the old remote-tracking ref, so the fix drops that ref when `origin` answers and has no such branch. `isengard merge` has the same gap and is untouched.
- Implementer: `npx numenor baseline --shrink` removed three stale `src/records.ts` lint entries after my edits; nothing was added to a baseline.
