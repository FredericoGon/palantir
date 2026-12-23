# 05: `isengard finish` opens the final pull request

**What to build:** `isengard finish`, without arguments, checks the feature of the folder and opens the final pull request from its feature branch to the base branch. See "`isengard finish`" in `.scratch/feature-branches/spec.md`; its lists of refusals and warnings are complete.

- **Command:** `engine/src/adapters/finish.ts` (new), with the command and usage text in `engine/src/cli.ts`. It fetches both branches and works from `origin` only: no agent, claim or record, no change to a local branch, no push and no merge. Tracked files may have changes.
- **Refusals:** the six in the spec, each with a non-zero exit status, plus those of ticket 01 about the feature branch. Conflicts are found with `git merge-tree --write-tree`, after the same Git version check `isengard merge` makes.
- **Warnings:** behind the base branch without a conflict, and local commits that aren't on `origin`.
- **Title and text:** `engine/src/core/final-pull-request.ts` (new), using `pullRequestTitle` and the ticket key. The ticket list sits between two hidden comment markers, which ticket 06 relies on.
- **Publisher** (`engine/src/publisher.ts`): `openPullRequest` can skip its push, and `findOpenPullRequest` can also filter by target branch.
- **An open final pull request:** `finish` opens no second one; it prints the URL of the open one. Ticket 06 adds the refresh.
- **Docs:** the command in `engine/README.md`.

Covers stories 5 (for `finish`), 11, 12 and 14.

**Blocked by:** 04

**Status:** done

- [x] With every ticket done, `finish` opens a pull request from the feature branch to the base branch and prints its URL
- [x] The title uses the spec's title without `Spec:`, with the ticket key or else the feature's name in front; without a title in the spec, the feature's name takes its place
- [x] The text has the spec's path, every ticket's id and title with `wontfix` ones marked as left out, what was and wasn't checked, and how to merge
- [x] Each of the six refusals has a test, exits non-zero and opens nothing; the one for open tickets lists them all with their status
- [x] The conflict refusal names the files and prints the commands with the real base branch
- [x] Both warnings are printed and the pull request is still opened; local commits are not pushed
- [x] With a final pull request already open, no second one is opened; an open pull request to another branch is not mistaken for it
- [x] `finish` leaves no claim or record and changes no local branch or file
- [x] The new `gh` arguments are tested against a fake `gh` script
- [x] `engine/README.md` and the usage text are updated; `npm run check` in `engine/` passes

## Comments

- Read the entry on `ghPublisher` in `docs/agents/lessons.md` before changing the publisher.
- Implementation notes:
  - Ticket list markers in `engine/src/core/final-pull-request.ts` are `<!-- isengard:tickets:start -->` and `<!-- isengard:tickets:end -->` (exported as `TICKET_LIST_START` and `TICKET_LIST_END` for ticket 06).
  - When a spec has no `#` title, `finalPullRequestTitle` returns `<feature>` without a ticket key (avoiding `<feature>: <feature>`) and `<key>: <feature>` with a ticket key, delegating to `pullRequestTitle`.
  - Open tickets (refusal 4) are checked before "no done ticket" (refusal 3), so a feature whose only tickets are still open lists them with their status, while a feature with no tickets or only `wontfix` tickets gets the "no done ticket" refusal.
