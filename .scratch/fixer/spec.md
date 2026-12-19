# Spec: Fixer

**Status:** planned

Idea #62. The decision behind it is ADR 0018. It builds on ADR 0003 (Isengard is the only writer), ADR 0007 (Questions), ADR 0009 (Palantír actions call Isengard commands), ADR 0011 (merger), ADR 0012 (one provider per ticket), ADR 0013 (claim), ADR 0014 (quota), ADR 0015 (failed-branch refs) and ADR 0016 (project check). It uses the terms Fixer, Note, Fixed, Session, Awaiting review, Question, Claim, Watch, Ticket record, Failed-branch ref and Kept branch in `CONTEXT.md`.

## Problem Statement

A developer reviews a ticket's pull request and wants something changed. Isengard offers only two ways on: merge it as it is, or retry the ticket from its first role. To get one change made, the developer has to check out the ticket branch and do it by hand, or explain the ticket, the branch and the change to an agent outside Isengard, where Palantír shows nothing of the work and no record is kept.

The same gap follows a failed project check. The pull request stays a draft, and nothing in Isengard can be asked to get the check passing.

The developer may have written the review as comments on GitHub, or may only have it in their head or in a chat on their own machine. Both have to work.

## Solution

`isengard fix <ticket>` starts the fixer on a ticket's open pull request. It reads the developer's own comments from GitHub, takes an optional note, and runs one agent in a sandbox on the ticket branch. Then its retro runs, and the project's check. Isengard pushes the commits and posts one summary comment that answers every comment, and the ticket is awaiting review again.

Palantír shows a Fix button beside Merge. It opens a dialog that lists the comments that will be sent and the ones that will be skipped, with a box for a note.

Only a developer starts a fix. The watch never does, though it may resume a fixer whose Question was answered.

## User Stories

### Starting a fix

1. As a developer, I want to run `isengard fix <ticket>` after commenting on a pull request, so that my comments are dealt with on the same branch and pull request.
2. As a developer, I want to add `--note "<text>"` or `--note-file <path>`, so that I can ask for a change without writing on GitHub.
3. As a developer, I want to start a fix with only a note, so that a review done on my own machine is enough.
4. As a developer, I want to run `isengard fix <ticket>` on a `check-failed` ticket with no comment and no note, so that the fixer gets the check passing.
5. As a developer, I want to fix any ticket with an open pull request, whether it is `done`, `ready-for-human`, `check-failed` or `look-again`, so that I don't need a different way on for each.
6. As a developer, I want `isengard fix <ticket> --list` to show which comments would be sent and which are skipped and why, so that I can check before spending tokens.
7. As a developer, I want a fix refused, with the reason and before any tokens are spent, when there is nothing to fix, so that a mistyped command costs nothing.
8. As a developer, I want a fix refused when the local branch has commits GitHub doesn't have, so that my own work is never pushed or lost by accident.
9. As a developer, I want a fix refused when the provider's quota is too low, and `--ignore-quota` to start it anyway, as with the other commands.
10. As a developer, I want a fix refused while another session holds the project's claim, so that two agents never work in the project at once.

### What the fixer acts on

11. As a developer, I want every unresolved line thread of mine sent, including those on lines that have since changed, so that an outdated comment isn't lost.
12. As a developer, I want my review summaries and plain comments sent once, and not again after a fix has handled them, so that a second fix doesn't redo the first.
13. As a developer, I want a thread I left open after a fix to be left alone unless I have replied in it, so that keeping it open doesn't ask for the work twice.
14. As a developer, I want comments by anyone else listed as skipped and never sent, so that nobody else's text steers an agent on my machine.
15. As a developer, I want Isengard's own comments never sent back to the fixer, so that it doesn't act on its own summary.
16. As a developer, I want the latest failing check output sent whenever there is some, so that I don't have to paste it.
17. As a developer, I want my note kept in local records and never quoted in a commit, Question or comment, so that I can write it freely on a public project.

### What the fixer does

18. As a developer, I want the fixer to do what I asked and say in its report where it disagrees, so that I get the change and the objection.
19. As a developer, I want the fixer to ask a Question when a comment is unclear or contradicts the spec, so that it doesn't guess.
20. As a developer, I want every comment to have an entry in the report, so that none is silently skipped.
21. As a developer, I want the commit message to explain the changes comment by comment, so that the history says why.
22. As a developer, I want the fixer not to bring the branch up to date with the base branch, so that what it changed is easy to see.

### How it ends

23. As a developer, I want the commits pushed and one summary comment posted when the check passes or the project has none, so that I can review the result on GitHub.
24. As a developer, I want the ticket to be awaiting review again, shown as "awaiting review · fixed" with its pull request link, so that I know to look.
25. As a developer, I want a draft pull request to come out of draft when the failed check was the only reason it was one, so that I can merge it.
26. As a developer, I want a `ready-for-human` ticket's pull request to stay a draft after a fix, so that what is left for me isn't forgotten.
27. As a developer, I want a fix that needed no code change to post its explanation and count as fixed, so that a question in a review gets an answer.
28. As a developer, I want a fix whose check still fails to push, post the summary and make the pull request a draft, so that the work is visible but not mergeable by mistake.
29. As a developer, I want to answer the fixer's Question with `isengard answer` or in Palantír, and have the same fix carry on with the same comments and note, so that nothing has to be given again.
30. As a developer, I want the pull request untouched while a Question is open, so that half-done work isn't on GitHub.
31. As a developer, I want a fix that fails, is stopped, hits a limit or has its push rejected to push nothing, put the local branch back and keep its commits in a failed-branch ref, so that the pull request is exactly as I left it.
32. As a developer, I want a ticket to keep the state it had before an unsuccessful fix, with the reason the fix failed, so that a failed fix never looks like a failed ticket.
33. As a developer, I want the comments of an unsuccessful fix to count as not handled, so that starting it again sends them again.

### Palantír

34. As a developer, I want a Fix button wherever a ticket has an open pull request and nothing is running in the project, so that I can start a fix from where I review the state.
35. As a developer, I want its dialog to list the comments to be sent and the ones skipped, so that I confirm exactly what the agent gets.
36. As a developer, I want to type a note in that dialog, so that I don't need a terminal.
37. As a developer, I want a refusal shown in the page, so that a click never silently does nothing.
38. As a developer, I want to see the fixer working, with its own character, like any other role.

### Projects

39. As a developer, I want to override the fixer's role file, provider settings, model and effort in a project, as with other roles.
40. As a developer, I want the fixer to run on the ticket's own provider, so that a ticket isn't split between two.

## Implementation Decisions

### The command (`engine/src/cli.ts`)

```
isengard fix <ticket> [--note "<text>" | --note-file <path>] [--ignore-quota]
isengard fix <ticket> --list [--json]
```

- `<ticket>` takes the same forms as `isengard merge`. A plan is refused: "Plans can't be fixed yet." A kept branch is refused, pointing at `isengard retry`.
- `--note` and `--note-file` together are refused. An empty or whitespace-only note counts as no note. `--note-file` is read before anything else happens and Isengard never deletes it.
- `--list` is read-only. It takes no claim, starts no session, writes no record and checks no quota.
- The usage text and `engine/README.md` describe the command.

`--list --json` prints one object. `refusal` holds the reason a fix without a note would be refused, or is `null`:

```json
{
  "schemaVersion": 1,
  "ticket": "example/01-first",
  "pullRequest": { "number": 12, "url": "https://github.com/…/pull/12" },
  "account": "octocat",
  "comments": [
    { "id": "PRRC_…", "kind": "thread", "path": "src/a.ts", "line": 10, "outdated": false, "author": "octocat", "body": "…", "url": "…" }
  ],
  "skipped": [
    { "id": "IC_…", "kind": "comment", "author": "someone", "body": "…", "url": "…", "reason": "other-author" }
  ],
  "checkFailing": false,
  "refusal": null
}
```

`kind` is `thread`, `review` or `comment`. Skip reasons are `other-author`, `isengard`, `resolved` and `handled`. The text form shows the same facts. A refusal that a note would lift ("nothing to fix") is given as `"nothing-to-fix"`, so that Palantír can keep the dialog open for a note; any other refusal is its message.

### Refusals

Checked in this order, all before a sandbox is made:

1. The ticket doesn't exist, is a plan, or has a kept branch.
2. It has an open Question. The message points at `isengard answer`.
3. It has no open pull request, or its branch isn't on origin, or origin's branch isn't at the pull request's head.
4. Its local branch has commits origin lacks: "Push them or delete the branch." A missing local branch is created from origin's, and one that is behind is fast-forwarded.
5. The branch is checked out in a worktree that isn't Sandcastle's, or in a Sandcastle worktree with uncommitted changes.
6. There is nothing to fix: no note, no unhandled comment, and the ticket is not `check-failed`.
7. The fixer has no model for the ticket's provider, or the provider's quota is too low (ADR 0014), unless `--ignore-quota` is given.

Rules 3 to 5 are the merger's, now private to `engine/src/merge.ts`. Move them, with the helpers for restoring a status after a Question and for resuming a session, to a shared module that both commands use. The merger's behaviour doesn't change. When resuming after a Question, rule 2 doesn't apply, and rule 4 allows the fixer's own unpushed commits.

### Reading the comments

The `Publisher` interface (`engine/src/publisher.ts`) gains two methods, both using `gh`:

- `readReviewComments(pullRequest)`, through `gh api graphql`. It returns the signed-in account, the review threads (`id`, `path`, `line`, `originalLine`, `subjectType`, `isResolved`, `isOutdated`, and their comments), the reviews (`id`, `body`, `state`, `submittedAt`) and the plain comments. Every item carries its author, `url`, `createdAt` and `viewerDidAuthor`. All lists are read to their last page, including the comments inside a thread. A comment on a whole file (`subjectType: FILE`) has no line, although GitHub gives line 1.
- `convertToDraft(pullRequest)`, through `gh pr ready <number> --undo`.

If reading the comments fails, the fix is refused with `gh`'s message, also when there is a note: otherwise comments would be silently left out.

Choosing what to send is a pure function in `engine/src/core/`, from that result plus the ids handled so far:

- **Whose:** `viewerDidAuthor` decides. Names are never compared.
- **Isengard's own:** every comment Isengard posts on a pull request, the merger's "look again" comment included, now ends with the hidden marker `<!-- isengard -->`. Any comment holding that marker is skipped. "Look again" comments posted before this release have no marker, so their fixed closing sentence ("This update holds code you haven't seen. …") is recognised too.
- **Threads:** unresolved threads count, outdated or not. A thread is sent when it holds a comment by the account that isn't handled. The comments by the account in it are sent in order; other people's are listed as skipped.
- **Threads handled before:** a thread that is still open and whose comments by the account are all handled goes to the fixer under "already handled, leave alone". A reply by the account makes the thread count again, with the whole of the account's side of it sent.
- **Reviews and plain comments:** sent once, unless empty. A review's line comments are treated as threads, not as part of the review.
- **Drafts:** a review in state `PENDING` is ignored, along with its comments.
- **Edits:** editing a handled comment doesn't make it count again. The developer replies or comments anew.

### The run

`fix()` follows `merge()`: it takes the claim (ADR 0013) with a session started by `fix`, fetches, applies the refusals, writes live status for Palantír and runs one agent in a sandbox on the ticket branch.

- **Session:** always fresh, except after a Question. It never resumes the implementer's session.
- **Prompt:** the ticket, the spec, the branch's diff against the base, the comments with their path, line and diff excerpt, the threads already handled, the note under its own heading, and the latest failing check output when the ticket's last check failed. That check is the one in the ticket's latest record that has a check and isn't `not-fixed`, since an unsuccessful fix's commits were put back. Each comment gets a short label (`C1`, `C2`, …; the note is `N`, the check `K`) that the report refers to. If an earlier fix of these comments pushed commits but ended `check-failed`, the prompt says so.
- **Provider:** the ticket's, or the primary provider with the usual stale reason when that one is no longer listed. `latestTicketProvider` ignores fixer runs, as it does the merger's.
- **Role file:** `engine/roles/fixer.md`, with the same sections as `merger.md`. Default for Claude Code: Opus, medium effort. In `engine/src/config.ts`, `fixer` is barred from `pipeline` like the merger, but unlike the merger its settings are resolved for every listed provider, since any can be the ticket's. `ANTIGRAVITY_DEFAULT_MODELS` gains an entry for it. A provider without a default model and without a `fixer` setting must not make the whole configuration invalid, or upgrading would break existing projects: only a fix that needs that provider is refused, naming the setting to add.
- **Role rules:** do what was asked, even when it disagrees, and say so in the report. Ask a Question when a comment is unclear or contradicts the spec. Never skip a comment silently. Explain the changes by comment in the commit message, in its own words. Never quote the note, in a commit, a Question, the report or a lesson. Don't merge or rebase the base branch. Don't change the ticket's status, push or use `gh`.

Then the retro, as for every role, then the project's check with its usual single fix-up. No reviewer runs. The retro's prompt after a fix says not to quote the note, because a lesson it commits is pushed with the branch. A retro that fails or hits a limit never fails the fix, as for other roles. The check and fix-up steps now live in the ticket pipeline in `engine/src/session.ts`; make them callable for one role's commits, so that `fix()` and the pipeline share them. The check runs also when the fixer committed nothing but the ticket is `check-failed`; otherwise no commits means no check.

### The report

The fixer ends with a structured report: for each label, `changed`, `no-change` or `disagreed`, and a sentence or two of explanation. A check fix-up doesn't write one. If a label is missing or the report can't be parsed, Isengard asks the same session for it once. If it is still incomplete the fix fails.

Isengard builds the summary comment from the report:

- one entry per comment, with a link to it and the explanation;
- the note's entry headed "From the developer's note", with the fixer's explanation and not the note's text;
- the check's result, with the failing commands if it still fails;
- the hidden marker.

If any line of the note of 20 characters or more appears word for word in the report, that entry's explanation is replaced by "Done as asked in the note." There are no replies in threads, and threads are never resolved.

### Endings

| Ending | Branch | Pull request | Outcome |
|---|---|---|---|
| Check passes, or no check | pushed | summary; out of draft if the check was the only reason | `fixed` |
| No code change needed | pushed if the retro committed a lesson | summary | `fixed` |
| Check still fails | pushed | summary, then draft | `check-failed` |
| Question | committed locally | untouched | as other Questions |
| Failed, stopped, limit hit, push rejected | put back | untouched | `not-fixed` |

- **No code change on a `check-failed` ticket:** the check decides. If it still fails the outcome is `check-failed`, not `fixed`.
- **Draft:** "the check was the only reason" means the ticket's status in its file is `done`. With `ready-for-human` the pull request stays a draft.
- **Order:** push, then the comment, then the draft change. Isengard never force-pushes. Once the push has succeeded the fix has happened, so a failure to comment or to change the draft state is a warning in the output and the record, with the summary's text kept in the run's log. Some GitHub plans don't support converting to a draft.
- **`not-fixed`:** a new outcome with a `reason`, like the merger's `not-merged`. It must not be recorded as `failed`: the ticket would then be reported as `branch-kept`, and `isengard retry` would remove the branch behind an open pull request.
- **Putting the branch back:** commits beyond the branch's starting commit are first kept in a failed-branch ref (ADR 0015), then the local branch is reset to that commit and the Sandcastle worktree removed. The branch isn't deleted. This reuses the back-up step in `engine/src/adapters/branches.ts`, now private to `dropBranch`.
- **Limits:** a limit hit midway, by the fixer or its check fix-up, ends as `not-fixed`. There is no paused state for a fix.

### Questions

The fixer asks as any role does (ADR 0007). Its work so far is committed on the local branch, and the record keeps the labelled comments and the note. `isengard answer` hands the answer to `fix()` when the asking role is `fixer`, as it does for the merger, and skips the preflight that expects a new ticket branch.

- The resumed run uses the saved comments and note. Comments written since then wait for the next fix.
- It resumes the fixer's session, with a fresh session as the fallback. The fallback prompt adds the Question and answer.
- The shared answer prompt says to mark the ticket done. The fixer gets its own wording.
- Answering sets the ticket file to `ready-for-agent`. The status origin's branch has is restored when the fix ends, as the merger does.
- If the resumed fix fails, the commits from before the Question are put back and kept in the ref too.
- `isengard run` and the watch hand a resumable fixer to `fix()`, as they hand the merger's to `merge()`, counted against the same cap and quota. A resumed fix that ends `not-fixed` isn't tried again by a watch; a developer starts it.

### Records and ticket states

- `RECORD_SCHEMA_VERSION` goes from 9 to 10. `TicketOutcome` gains `fixed` and `not-fixed`, and `StartedBy` gains `fix`. `fixed` is separate from the check's own `fixed` result, which means its fix-up worked.
- A ticket record written by a fix has a `fix` object: the labelled comments with their ids, the note, the report, the starting commit, the summary comment's URL and any warnings. Older records have none, and stay readable.
- Handled ids are those in the ticket's records with outcome `fixed`. A fix that ended `check-failed` or `not-fixed` handled nothing.
- `isengard tickets` derives a ticket's state from its latest record that isn't `not-fixed`, so an unsuccessful fix leaves `awaiting-review`, `check-failed` or `look-again` as it was. When the unsuccessful fix had asked a Question, the `asked` record of that same fix is passed over too. The failed fix's reason is added as `lastFix: { outcome, reason, failedRef }`.
- After `fixed` the state is `awaiting-review` with `lastFix.outcome` `fixed`. `TICKETS_SCHEMA_VERSION` goes from 6 to 7.
- `isengard merge` accepts a ticket that is `fixed` under its usual rules.

### Palantír (`server.mjs`, `index.html`)

- **Fix button:** beside Merge wherever Palantír shows a ticket's open pull request, and also on `check-failed` tickets, whose draft has no Merge button. Offered only while nothing is alive in the project, and only with Isengard 0.17.0 or later (`ACTION_NEEDS`, in both files).
- **List:** `GET /fix-list?project=<id>&ticket=<id>` runs `isengard fix <ticket> --list --json` and returns its result. It accepts only known projects and valid ticket ids, as the actions do.
- **Dialog:** modelled on the provider dialog. It shows the comments to be sent, the skipped ones with their reasons, whether the failing check will be sent, and the note box. Comment text is escaped and shown as plain text. The start button is off while there is nothing to fix and the note is empty. A refusal replaces the list.
- **Starting:** the action `fix` goes through the existing `/action` endpoint and its own-page check, and starts detached with the merger's longer wait, so that refusals come back to the page.
- **The note** goes in the request body, never in a URL. The server writes it to a new file with mode 0600 in a private temporary directory and passes `--note-file`. Process arguments can be seen by other users, so it never passes `--note`. It removes the directory once the start has been answered or the process has ended, whichever is first. The note isn't logged.
- **Showing it:** `fixed` reads "awaiting review · fixed" with the pull request link; `not-fixed` reads "not fixed" with its reason. The note isn't shown. The fixer already has its character. New record fields are forwarded where the server copies ticket fields by name, and the demo data gains a fixed ticket.
- Records of schema 9 and 10 both display.

### Delivery order

The typed note comes first, end to end: the command, the run, its endings and the records. The GitHub comments come next, then Questions, then Palantír. A fix with only a note is useful on its own, and most reviews so far left nothing on GitHub. Until comments are read, `isengard fix` without a note is refused unless the ticket is `check-failed`. The release waits for all of it.

## Testing Decisions

Tests check behaviour through the commands and Palantír's endpoints, not private helpers. Engine tests use the existing fakes: fake agents, a fake publisher, local bare remotes and no sandbox.

- **Choosing comments** (pure function): the account's and others' comments; resolved, outdated and handled threads; a reply to a handled thread; pending reviews; empty review bodies; comments with the marker; an old "look again" comment without it.
- **`gh` output:** the GraphQL reader is tested against real responses saved as fixtures, with more than one page. An agent in a sandbox can't produce these, so that ticket is blocked until a developer captures them on a test pull request and commits them. Account names, repository names, ids and URLs in them are replaced with made-up ones.
- **Configuration:** a project listing a provider with no default model still loads after the upgrade, and only a fix on that provider is refused.
- **`isengard fix`:** every refusal, checking that no agent was started; a note only; comments only; both; a bare fix on a `check-failed` ticket; and every row of the endings table, checking origin's branch, the local branch, the failed-branch ref, the comment, the draft state and the record.
- **After the push:** a failing comment and a failing draft change each leave the outcome as it was, with a warning.
- **The note:** absent from commits made by Isengard, the summary and `isengard tickets`, also when the fake agent quotes it in its report.
- **The report:** complete, missing an entry then completed, and still incomplete.
- **Questions:** asked, answered by `isengard answer`, by `isengard run` and by a watch; comments added meanwhile are left for the next fix; the ticket's status is restored; a failed resumed fix isn't retried by a watch.
- **States:** a `not-fixed` after each of `done`, `ready-for-human`, `check-failed` and `look-again` leaves the state as it was, and never gives `branch-kept`, also when the fix had asked a Question first.
- **Merger:** its existing tests still pass after the shared code moves, plus one for the marker.
- **Palantír:** the endpoint, the action's arguments and validation, the note file's mode and removal, escaping of comment text, the version gate, and both record schemas.

A developer checks the dialog, the chips and the summary comment by eye, on the demo and in the trial.

## Out of Scope

- A list of trusted reviewers whose comments count too.
- Replying in threads or resolving them.
- Fixing a plan's pull request.
- Running the reviewer after a fix.
- Bringing the branch up to date with the base branch. The merger does that.
- Starting fixes from the watch, or several tickets at once.
- Pausing a fix at a limit and continuing later.

## Release and Upgrades

1. Ship as Isengard 0.17.0, following `docs/releasing.md`. A developer publishes it.
2. Before publishing, a developer runs a trial on a throwaway GitHub project with a pull request that has real line threads (one outdated, one resolved), a comment on a whole file, a review summary and a plain comment. It covers a fix from comments, one from a note only, a second fix after a reply in a handled thread, a check that still fails, and an answered Question, from both the command line and Palantír.
3. Upgrade Project A, Project B and the remaining projects that use Isengard. No configuration change is needed to upgrade. A project listing a provider without default models sets the `fixer` model before fixing that provider's tickets.
4. Palantír works with projects on older versions throughout, without the Fix button.
