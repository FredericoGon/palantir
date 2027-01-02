# 02: Collect GitHub pull requests, issues, ideas and Isengard counts in GET /whats-next

**What to build:** Extend `whats-next.mjs` (passing any shared helpers from `server.mjs` such as `installedVersion`, `versionAtLeast`, `TICKETS_NEEDS`, `readRecords`, `buildTickets`, `waitingOf`, and `ideasFailure`) so each discovered project in `GET /whats-next` collects its GitHub pull requests, open issues, open ideas, and Isengard waiting count.

For each project where Isengard is installed:

- Run `node_modules/.bin/isengard tickets --json` under the per-command timeout when the installed version is at least `TICKETS_NEEDS` (`0.6.0`).
- Collect the set of branches belonging to unfinished tickets (`status !== "done"`, `status !== "wontfix"`, `state !== "done"`) and unfinished plans (`plan !== null && plan !== "planned"`, using `planBranch`).
- Count what waits for the developer on the main page: `waitingForYou.length` plus features whose `plan` is `"ready"`, `"waiting-for-answer"`, or `"awaiting-review"`. Sum these counts across projects into the top-level `waitingOnMainPage`.
- An older Isengard can return a valid list without `waitingForYou` (it was added in list schema 9). Still use that list for branches and plans, and still count its plans, but add a `project.notes` entry saying that the project's waiting tickets weren't counted because its Isengard is too old. Never treat the missing field as zero without saying so.
- If `isengard tickets --json` cannot be run or fails (or returns unreadable output):
  - Fall back to `.isengard/runs.jsonl` (via `buildTickets(records)`) for the branches of unfinished tickets and plans, excluding any ticket whose latest outcome is `"merged"`, any ticket whose local file at `ticketPath` already has status `done` or `wontfix`, and any plan whose local spec at `ticketPath` already has status `planned` or `wontfix`.
  - Tell the caller that the project's Isengard tickets were not counted. When Isengard gives a normal reason — such as `"No feature branch is checked out"` (see `notOnFeatureBranchRefusal` in `engine/src/core/feature-branch.ts`) — record it in `project.notes` (not `project.warnings`) so it is not treated as an error. Otherwise record it in `project.warnings`.

For each project where `hasGitHubOrigin` is `true` (skipping `gh` on local-only or non-GitHub Isengard repos so they do not emit spurious `gh` warnings):

- Read open pull requests with `gh pr list --state open --limit 200 --json number,title,body,createdAt,updatedAt,url,headRefName,isCrossRepository,isDraft,statusCheckRollup,comments` (verify exact field names with `gh pr list --help`).
- Exclude any pull request whose `headRefName` matches an unfinished ticket's or plan's branch in the same repo. A pull request from a fork (`isCrossRepository` is true) never belongs to a ticket or plan, even when its branch has the same name. A ticket marked `done` or `wontfix` no longer hides its pull request.
- Assign every remaining pull request one status tag in this order:
  1. `"Draft"` when `isDraft` is true;
  2. `"No checks"` when `statusCheckRollup` is empty or absent;
  3. `"Checks failed"` when any check run has a failing conclusion (`FAILURE`, `TIMED_OUT`, `CANCELLED`, `ACTION_REQUIRED`, `STARTUP_FAILURE`, `STALE`) or any status context has state `FAILURE` or `ERROR`;
  4. `"Checks running"` when any check run is not `COMPLETED` or any status context is `PENDING` or `EXPECTED`;
  5. `"Ready to review"` otherwise.
- Add remaining pull requests to `project.waiting` with stable `id: "pr:<number>"`, `kind: "pr"`, `ref: "PR <number>"`, `number`, `title`, `tag`, `createdAt`, `updatedAt`, `url`, `body`, and `comments` (`author`, `body`, `createdAt`).
- Read open issues with `gh issue list --state open --limit 200 --json number,title,body,createdAt,updatedAt,url,labels,comments` (verify exact field names with `gh issue list --help`).
- Split open issues by whether their `labels` contain `idea` (case-insensitive on label name):
  - Issues without `idea` go into `project.unfinished` (`id: "issue:<number>"`, `kind: "issue"`, `ref: "#<number>"`, `number`, `title`, `createdAt`, `updatedAt`, `url`, `body`, `comments`).
  - Issues with `idea` go into `project.ideas` (`id: "idea:<number>"`, `kind: "idea"`, `ref: "#<number>"`, `number`, `title`, `priority`: `"high"` if `high priority` label is present even when `low priority` is also present, `"low"` if only `low priority` is present, else `"normal"`, `createdAt`, `updatedAt`, `url`, `body`, `comments`).
- Sort `project.ideas` by priority (`"high"`, then `"normal"`, then `"low"`), oldest `createdAt` first within each group (items without a date last).
- Sort `project.waiting` and `project.unfinished` oldest `createdAt` first, items without a date last.
- If the raw `gh pr list` result has 200 entries (before filtering out Isengard ticket/plan branches) or the raw `gh issue list` result has 200 entries, set `project.truncated.prs` or `project.truncated.issues` to `true` so the view can say that more exist.
- If a `gh` command fails or times out for one project, record a clear warning in `project.warnings` without affecting other projects. Never modify GitHub or any repo.

**Blocked by:** 01

**Status:** done
**Size:** medium (~350 lines)

- [x] Open pull requests on an unfinished ticket's branch or an unfinished plan's branch (from `isengard tickets --json`) are excluded, while pull requests on a `done` ticket's branch, a `wontfix` ticket's branch, a branch of no ticket, or a fork's branch with the same name as a ticket's appear in `project.waiting`.
- [x] When `isengard tickets --json` fails, pull request branch filtering falls back to `.isengard/runs.jsonl` records; a normal refusal such as `"No feature branch is checked out"` is recorded in `project.notes` (not `project.warnings`), while an unexpected failure is recorded in `project.warnings`.
- [x] Every waiting pull request carries the exact check status `"Draft"`, `"Checks failed"`, `"Checks running"`, `"No checks"`, or `"Ready to review"`, plus its full `body` and `comments`.
- [x] `waitingOnMainPage` sums Isengard's `waitingForYou` entries and plans in `ready`, `waiting-for-answer`, or `awaiting-review` across projects (excluding `answered`, `paused`, and `planned`). A list without `waitingForYou` still counts its plans and adds a note that the project's waiting tickets weren't counted.
- [x] Open issues without `idea` land in `project.unfinished` (oldest first), open `idea` issues land in `project.ideas` sorted high priority -> rest -> low priority (oldest first within each, both labels counted as high), and reaching 200 pull requests or 200 issues sets `project.truncated.prs` / `project.truncated.issues`.
- [ ] Add HTTP tests in `test/whats-next-github.test.mjs` with fake `gh` and `isengard` stand-ins covering all PR filtering cases, all 5 PR check states, fallback to run records, normal vs error Isengard refusals, a list without `waitingForYou`, a fork's pull request with a ticket's branch name, waiting count, idea priority order, 200 limit, comments/body forwarding, and per-project `gh` failure/timeout isolation; verify `npm test` at root and `npm run check` in `engine/` pass.

## Comments

Check real `gh pr list --json` and `gh issue list --json` output shapes (especially `statusCheckRollup` entries for CheckRun vs StatusContext — see `checkOf` in `engine/src/publisher.ts` for reference — and `comments` author shapes) before writing fixtures, using made-up projects and accounts only.

### Implementation notes

- `server.mjs` passes `installedVersion`, `versionAtLeast`, `TICKETS_NEEDS`, `readRecords`, `buildTickets`, `waitingOf`, and `ideasFailure` to `readWhatsNext` in `whats-next.mjs`.
- `whats-next.mjs` runs `isengard tickets --json` (when installed version `>= 0.6.0`), `gh pr list`, and `gh issue list` concurrently per project under the per-command timeout, skipping `gh` on projects where `hasGitHubOrigin` is `false`.
- An older Isengard version (`< 0.6.0`) skips running the CLI, falls back to `.isengard/runs.jsonl` for hidden branches, and records a `project.notes` entry; an unreadable/missing package version records a `project.warnings` entry and falls back to `.isengard/runs.jsonl`.
- In `.isengard/runs.jsonl` fallback, local status reads resolve `ticketPath` with `realpath` and refuse paths outside the project root.
- `gh pr list --help` and `gh issue list --help` were verified for every requested JSON field, and `statusCheckRollup` / `comments` shapes match `engine/src/publisher.ts`, `engine/test/finish-publisher.test.ts`, and `engine/test/fixtures/review-comments/`. Live `gh` output could not be captured inside the sandbox because `gh` is not signed in here; please verify once against a real signed-in GitHub repo during human review.
- `test/whats-next.test.mjs` fixtures were updated so its `gh` stub answers `pr list` / `issue list` with `[]` and its Isengard stubs install a versioned package layout.
- `test/whats-next-github.test.mjs` and the affected root tests (`test/whats-next.test.mjs`, `test/tickets.test.mjs`, `test/waiting-for-you.test.mjs`, `test/ideas.test.mjs`, `test/pulls.test.mjs`, `test/other-devices.test.mjs`) all pass. The final criterion remains unticked because full `npm test` and `cd engine && npm run check` verification waits for Isengard's check.
