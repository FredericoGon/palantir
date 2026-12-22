# Spec: one pull request per feature

**Status:** ready-for-planner

Idea #177. It builds on ADR 0019, which holds the reasons, and on ADRs 0008, 0011, 0013 and 0018. It uses the terms Base branch, Feature branch, Final pull request, Done ticket, Ready ticket, Merger, Watch and Claim in `CONTEXT.md`.

## Problem Statement

Today a feature's spec, its plan and each of its tickets reach the base branch on their own. That suits a project with one developer. It doesn't suit a project where a feature must stay in one piece: if the feature is held back after some tickets are merged, each has to be reverted, and moving the feature elsewhere means collecting many merges.

A developer can work around it by setting `baseBranch` to a hand-made branch in `.isengard/config.local.json`. They must change it for every feature, and forgetting it sends work to the base branch. Nothing helps them open the pull request at the end.

## Solution

A project can set `featureBranch` in its committed configuration. Each feature then has its own branch, created by the developer, which collects the spec, the plan and the tickets. Every ticket keeps its small pull request, now into the feature branch.

When every ticket is done, the developer runs `isengard finish`. It opens the final pull request, which brings the whole feature to the base branch.

A project that doesn't set `featureBranch` works exactly as before.

A feature, from start to end:

1. The developer creates the feature branch, pushes it, and commits the spec on it.
2. `isengard plan`, `run`, `watch`, `fix` and `merge` work as they do today, with the feature branch in place of the base branch.
3. `isengard finish` opens the final pull request.
4. Whoever decides for the project merges it on GitHub.
5. The developer deletes the feature branch.

## User Stories

1. As a developer, I want to choose once per project that features get their own branch, so that I can't forget it for one feature or on one machine.
2. As a developer whose project doesn't set it, I want nothing to change, so that I can upgrade safely.
3. As a developer, I want each ticket to keep its own small pull request, so that I find mistakes before later tickets build on them.
4. As a developer, I want the spec, the tickets and the code to reach the base branch together, so that the feature can be held back or cherry-picked as a whole.
5. As a developer, I want Isengard to print the exact command when the feature branch is missing, not pushed or not checked out, so that no work goes to the wrong place and no tokens are wasted.
6. As a developer, I want Isengard to work only on the feature I have checked out, so that another feature's ticket never lands on this branch.
7. As a developer, I want to work on several features at once with one Git worktree each, so that they don't wait for each other.
8. As a developer, I want a watch to stay on the feature it started with, so that switching branches doesn't change what it works on.
9. As a developer, I want to see how far the feature branch is behind the base branch, so that I know when to bring it up to date.
10. As a developer, I want to be told when every ticket is done, so that I know I can open the final pull request.
11. As a developer, I want one command that opens the final pull request with its title and list of tickets, so that I don't write them by hand.
12. As a developer, I want that command to refuse when a ticket isn't done or the branch conflicts with the base branch, so that I don't ask for a review too early.
13. As a developer, I want to run it again after adding a ticket, so that the open pull request's list is right and my own text is kept.
14. As a reviewer, I want the final pull request to say what was checked and what wasn't, so that I know what to look at.
15. As a developer, I want the documentation to say how to handle review changes, a feature that is held back and a cherry-pick, so that I don't have to work them out.

## Implementation Decisions

### The setting

- **Key:** `featureBranch` in `.isengard/config.json`, a pattern such as `"feature/{feature}"`. `{feature}` stands for the feature's folder name in `.scratch/`. Without the key, nothing in this spec applies.
- **`baseBranch` keeps its meaning:** it is where the final pull request goes.
- **What is refused,** as a configuration error that names the key:
  - a pattern without `{feature}`, or with it more than once;
  - a pattern whose branches can't exist next to the base branch or the ticket and plan branches. Git can't hold both `a/b` and `a/b/c`, so `sandcastle/{feature}` clashes with the default `sandcastle/{feature}/{name}`;
  - a pattern that also matches the base branch or a ticket branch, such as `{feature}`, since Isengard couldn't tell them apart.

### Which feature Isengard works on

- **From the checked-out branch:** the branch checked out in the project folder is matched against the pattern, which gives the feature.
- **While a watch holds the project,** the feature is the watch's, whatever is checked out. The watch stores its feature branch in the live status (a new optional field in its section, so the status version stays the same) and passes it to the sessions, merges and fixes it starts. `tickets`, `answer` and `retry` read it from there.
- **One place decides:** the commands get a configuration in which the feature branch has already taken the place of `baseBranch`, plus the feature's name and the original base branch. Cutting ticket branches, choosing pull request targets, readiness, `.isengard/base/`, merging and cleaning up then need no change of their own. Role prompts also name the feature branch as the base.
- **Only that feature:** the list of tickets holds only the feature's own. `plan`, `merge`, `fix`, `answer`, `retry` and `run <ticket>` refuse a ticket or spec of another feature, naming the feature branch to check out.
- **`login`, `quota` and `stop`** don't need a feature and work on any branch.

### Refusals about the feature branch

They come before anything is started, claimed or recorded. Each prints the command to run.

| Situation | What Isengard prints |
|---|---|
| The checked-out branch is not a feature branch, and the command names no feature | How to check out a feature branch, and how to create one |
| The command names a feature whose branch doesn't exist, here or on `origin` | `git switch -c feature/csv-export --no-track origin/main` and `git push -u origin feature/csv-export` |
| The branch exists but isn't checked out here | `git switch feature/csv-export`, or the path of the worktree that has it |
| `origin` answers and doesn't have the branch (`run`, `plan`, `watch` and `finish`) | `git push -u origin feature/csv-export` |

- `--no-track` matters: without it, Git makes the new branch follow `origin/main`.
- The last check stops a session from doing its work and then failing to open the pull request. When `origin` can't be reached, today's behaviour stays: `run` warns and carries on.
- `isengard tickets` refuses too when no feature branch is checked out. Palantír already shows a failed `isengard tickets` as a note, so the message must make sense there and fit in its 300 characters.
- As today, `run` and `plan` also need tracked files without changes; `merge`, `fix` and `answer` don't.

### `isengard tickets` and other messages

- **Text:** the first line names the feature branch, the base branch and how many commits the feature branch is behind it. `isengard tickets` fetches nothing, so the number is as of the last fetch. `run` and each check of the watch now fetch the base branch as well.
- **Ready to finish:** when every ticket is `done` or `wontfix` on `origin/<feature branch>`, with at least one `done`, `isengard tickets` says to run `isengard finish`. So do `isengard run` when it finds nothing to do, and `isengard merge` after merging the last ticket.
- **JSON:** the schema version becomes 8, with a new `featureBranch` field: `null` without the setting, otherwise `{ "feature", "into", "behind", "readyToFinish" }`. `into` is the base branch, and `behind` is `null` when it can't be worked out. The existing `base` field holds the feature branch.

### `isengard finish`

- **Name:** `finish`, because the developer runs it when they consider the feature finished. It takes no arguments and works on the feature of the folder.
- **What it does:** it fetches the feature branch and the base branch, checks them, then opens or refreshes the final pull request and prints its URL. It works from `origin` only: it starts no agent, takes no claim, writes no record, changes no local branch and never merges.
- **It refuses,** with a non-zero exit status, when:
  1. the project has no `featureBranch`;
  2. `origin` can't be reached or lacks one of the branches;
  3. the feature has no `done` ticket on `origin/<feature branch>`;
  4. a ticket there is neither `done` nor `wontfix`: it lists them all with their status;
  5. merging would conflict with the base branch: it names the files and prints the commands (`git fetch origin`, `git merge origin/main`, resolve, `git push`);
  6. merging would change nothing, for example because the feature was already merged with a squash.
- **It warns and carries on** when the feature branch is behind the base branch without a conflict, and when the local feature branch has commits that aren't on `origin`.
- **Finding conflicts:** `git merge-tree --write-tree`, which touches no checkout. It needs Git 2.38, as `isengard merge` does, and an older Git is refused.
- **An open pull request** from the feature branch to the base branch is reused, also when it is a draft or was opened by hand. Its title and draft state are left alone.
- **Title of a new one:** the spec's title without a leading `Spec:`, in the same form as a ticket's: `<ticket key>: <title>`, or `<feature>: <title>` without a key. Without a title in the spec, the feature's name takes its place.
- **Text of a new one:** the spec's path; the list of tickets; that each ticket was reviewed and checked on its own and that Isengard did not check the feature as a whole; and that it should be merged with a squash or a merge commit, not with "Rebase and merge".
- **The list of tickets** has each ticket's id and title, with `wontfix` tickets marked as left out. It sits between two hidden comment markers. Running `finish` again replaces only what is between them, so text the developer wrote is kept. When the markers are missing, the list is added at the end.

### Unchanged on purpose

- **`isengard merge`** merges tickets and plans only. The merger never brings the base branch into the feature branch; the developer does, with a merge and never a rebase.
- **`isengard fix`** works on ticket pull requests only.
- **Palantír** needs no change. It shows each worktree as a project of its own, and "done" there means merged into the feature branch.

### Where the code goes

- `engine/src/core/feature-branch.ts` (new): the pattern checks, matching a branch to a feature, and the refusal messages. No Git.
- `engine/src/adapters/feature-config.ts` (new): loads the configuration, works out the feature and returns the resolved configuration. The commands that call `loadConfig` today call this instead, except `quota`.
- `engine/src/core/final-pull-request.ts` (new): the title, the text and replacing the list between the markers.
- `engine/src/adapters/finish.ts` (new): the command.
- `engine/src/config.ts`: the new key. `engine/src/tickets.ts`: `listTickets` keeps to the resolved feature. `engine/src/overview.ts`: the feature list keeps to it too, and has the new line and JSON field. `engine/src/status.ts` and `engine/src/watch.ts`: the watch's feature branch. `engine/src/cli.ts`: the command and the usage text.
- `engine/src/publisher.ts`:
  - `findOpenPullRequest` can also filter by target branch;
  - `openPullRequest` can skip its push, because `finish` must not push local commits;
  - two new methods read and replace a pull request's text.
- `runTicket` in `engine/src/session.ts` is over the complexity limits already, so nothing is added inside it.

### Documentation

- `engine/README.md` gets the key, `isengard finish`, the JSON change and a section "One pull request per feature" that covers:
  - the steps from start to end, with the commands;
  - several features at once: `git worktree add --no-track -b feature/csv-export ../shop-csv-export origin/main`; the ignored files a new worktree lacks (`node_modules`, `.env`, `.sandcastle/.env`, `.isengard/config.local.json`); that the run history in `.isengard/` goes when the worktree is removed; and that all sessions share one quota;
  - bringing in the base branch: merge, never rebase, and preferably while no ticket pull request is open;
  - changes asked for in the final review: small ones are committed on the feature branch, larger ones become new tickets, followed by `isengard finish` again;
  - merging: squash or merge commit, then deleting the branch and the worktree. Cherry-picking: `git cherry-pick <commit>` after a squash, `git cherry-pick -m 1 <commit>` after a merge commit;
  - holding a feature back: stop, push and leave the branch. Dropping it: close its pull requests and delete its branches. Shipping part of it: mark the other tickets `wontfix` and adjust the spec. Glossary and decision changes are held back too, unless they are copied to the base branch.
- `README.md` mentions the setting next to `baseBranch`.
- `docs/agents/triage-labels.md`: a ticket counts as done once it is merged into the feature branch, or the base branch when there is none; `wontfix` doesn't hold back the final pull request.

## Testing Decisions

The main seam is the commands, as in the existing engine tests: a throwaway Git repo with an `origin`, fake agents and a fake publisher. Tests check what a developer can see: branches, pull requests, messages and exit status.

- **Without the setting:** the existing tests pass unchanged, apart from the JSON schema version.
- **A whole feature,** in one test: plan, two tickets where the second waits for the first, merges, then `finish`. Every ticket and plan pull request goes to the feature branch, the second ticket becomes ready only after the first is merged there, and the base branch doesn't move.
- **Only this feature:** with a ready ticket of another feature on the branch, `tickets`, `run` and the watch leave it out, and naming it is refused.
- **Refusals:** each row of the table above, with nothing claimed, recorded or started.
- **Worktrees:** two worktrees of one repo each list and run only their own feature, and both can hold a claim at the same time.
- **Watch:** it keeps to its feature after the developer switches branches, and `tickets`, `answer` and `retry` agree with it.
- **`finish`:** each refusal and warning; a new pull request; a refresh that keeps the developer's text; a pull request opened by hand without markers; an open pull request to another branch, which is not reused; local commits that are not pushed.
- **Pure functions:** the pattern checks and the title and text, tested directly, as `core-ticket-key.test.ts` does.
- **The real publisher:** its new `gh` calls against a fake `gh` script, as existing tests do.

By hand, before the release, in a throwaway GitHub project:

- a real agent run in a Git worktree, once with `bwrap` and once with Docker, because a worktree's `.git` is a file and not a folder;
- a small feature from start to end, with `finish` run twice and the result merged with a squash.

## Out of Scope

- Choosing per feature instead of per project.
- Merging ticket pull requests automatically.
- Isengard creating or removing feature branches or worktrees.
- The merger bringing the base branch into the feature branch.
- Running the project's check on the whole feature; the project's CI does that.
- Opening the final pull request automatically or as a draft, merging it with Isengard, or running `isengard fix` on it.
- A status for features that are held back.
- Changes to Palantír, including a button for `finish`.

## Release and Upgrades

Ships in the next minor version of Isengard. Projects that don't set `featureBranch` need to do nothing.

A project that wants it first finishes the features already in progress, since their tickets live on the base branch. It then commits the setting to the base branch, before cutting the first feature branch, so that every feature branch has it. Projects using the `config.local.json` workaround remove their `baseBranch` override.
