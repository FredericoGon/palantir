# Spec: a project can check the whole feature before its final pull request

**Status:** ready-for-planner

It builds on ADR 0028 (the final check), ADR 0019 (feature branches) and ADR 0016 (the check). It uses the terms Final check, Final pull request, Feature branch, Base branch and Check in `CONTEXT.md`.

## Problem Statement

Some projects may only merge into their base branch when a code analyzer accepts the change, for example on test coverage and on new problems. The analyzer needs a token, and it judges the feature as a whole.

Isengard checks tickets one at a time. `isengard finish` then opens the final pull request without checking the feature, so the developer learns that the analyzer refuses it after the whole team has been asked to look.

`check` is the wrong place for the analyzer. Agents run those commands themselves, many times per ticket, and would need the token.

Two smaller gaps came up with it. No guide says how to run Isengard on a managed computer, where the organisation decides some of the settings. And the lesson review can add a sentence to a role file that already says nearly the same thing.

## Solution

A project can list commands under `finalCheck` in its Isengard config. When `isengard finish` has found nothing else in the way, it runs them on the developer's machine, in the project folder, and shows their output. If they all pass, it opens or refreshes the final pull request and says there which commit passed. If one fails, it opens and changes nothing.

No agent runs these commands or is told about them. Ticket pull requests into the feature branch are not affected. A project without the setting works exactly as before.

Isengard knows nothing about any particular analyzer: a command passes when it exits with 0.

Isengard starts no agent when the final check fails. The developer fixes the feature in the way that already exists for the final review: a commit on the feature branch, or new tickets. Then they run `isengard finish` again.

## User Stories

1. As a developer, I want to list a final check for one project, so that projects without an analyzer are not affected.
2. As a developer, I want to set it only on my machine, so that a project can use it without committing it.
3. As a developer, I want the final check to run once, when I finish the feature, so that ticket pull requests don't wait for it.
4. As a developer, I want Isengard to run it, and never an agent, so that no agent needs the token.
5. As a developer, I want the quick refusals to come first, so that I don't wait for a scan that could not have led to a pull request.
6. As a developer, I want it to run on exactly the commit the pull request will show, so that a pass means something.
7. As a developer, I want to see the output while it runs, so that I can read what the analyzer found.
8. As a developer, I want no pull request to open or change when it fails, so that nobody is asked to review a feature that can't be merged.
9. As a developer, I want to go ahead without it when the analyzer can't be reached, so that its problems don't stop my work, and the pull request must say so.
10. As a reviewer, I want the final pull request to say whether the final check passed and on which commit, so that I know what was checked.
11. As a developer, I want to run `isengard finish` again after new commits, so that the pull request names the commit that passed last.
12. As a developer, I want a mistake in the setting refused when the config loads, so that I don't find it at the end of a feature.
13. As a developer on a managed computer, I want one guide with the settings that matter there, so that I don't find each one through a failed run.
14. As the developer who runs lesson reviews, I want a repeated lesson merged into the existing sentence, so that role files stay short.

## Implementation Decisions

### 1. The setting

- `finalCheck` in `.isengard/config.json`: a non-empty list of non-empty command strings, validated like `check`, with an error that names `finalCheck`. `config.local.json` can set it too and replaces it, like every other key.
- `finalCheck` without `featureBranch` is refused when the config loads, because only a feature branch has a final pull request. The test is made on the two files together.
- There is no default, and Isengard never looks for an analyzer by itself.
- `checkLine` in `engine/src/roles.ts` and the role files don't mention it. `isengard run`, `merge`, `fix` and `watch` never run it.

### 2. When it runs

The change is in `engine/src/adapters/finish.ts`. The order becomes:

1. Everything `finish` refuses today, in today's order, then its warnings.
2. The search for an open final pull request. A problem with `gh` therefore shows before the final check.
3. With `finalCheck` set: the folder must match `origin`. `HEAD` must be the commit of `origin/<feature branch>`, and `git status --porcelain` must be empty. Otherwise `finish` refuses. It says which of the two is wrong, lists the files or says whether the folder is ahead, behind or diverged, and names what to do (commit and push, pull, or ignore the file).
4. The commands.
5. A second fetch of the feature and base branches. If the feature branch on `origin` is no longer the commit that was checked, `finish` refuses and says to pull and run it again. If the base branch moved, the ticket and merge checks of step 1 run again.
6. Opening or refreshing the pull request.

It runs on every `isengard finish`, also when a pull request is already open and when the same commit passed before.

Untracked files count in step 3, because a test file that was never committed could make the coverage pass. Files that Git ignores don't count. The README says to ignore the report folders the analyzer writes.

### 3. How the commands run

- On the host, from the repository root, each in a shell of its own, in order. The first failure stops the rest. The commands usually depend on each other (build, then analyze), so running the later ones would add only noise.
- They use the project folder and not a temporary worktree, so that installed packages and files that Git ignores, such as an env file, are there.
- Their output goes straight to the terminal. Isengard doesn't keep, shorten or repeat it.
- Isengard prints each command before it runs it, as written in the config.
- There is no time limit, because the developer is at the terminal. Ctrl-C ends the command and `finish`, and no pull request opens or changes.
- `finish` still takes no claim, writes no record and starts no agent.
- The runner is its own small module in `engine/src/adapters/`, given to `finish` as an option so that tests can replace it.

### 4. The token

- The commands get the environment `isengard finish` was started with. Isengard reads no env file, and has no setting for a token.
- The README shows two ways: export the variable only in the terminal that runs `isengard finish`, or let the command itself read a file that Git ignores.
- The README warns about three things. A token never goes into the command text in the config. It never goes into `.sandcastle/.env`, because Sandcastle passes that file's variables to the agents. And with `no-sandbox`, agents run with the developer's environment and can read the developer's files: a variable exported in the terminal that starts `isengard run` or `watch` is visible to them, and so is an env file.

### 5. When it fails

- `finish` exits with 1. The message names the command and its exit code. It says that no pull request was opened, or that the open one was not changed. It then gives the ways forward: commit a fix on the feature branch and push it, or add tickets and run them, then `isengard finish` again.
- Isengard can't tell a refused feature from an analyzer it couldn't reach, because both are only an exit code other than 0. So it never goes ahead by itself.
- `isengard finish --skip-final-check` goes ahead without running it, and skips steps 3 to 5 of section 2. The pull request then says that the final check was skipped. In a project without `finalCheck` the option is refused. It is the only argument `finish` takes.

### 6. What the pull request says

In `engine/src/core/final-pull-request.ts`:

- With `finalCheck` set, the sentence "Isengard did not check the feature as a whole; rely on CI and a review of the combined diff." is replaced by a line between two hidden markers, `<!-- isengard:final-check:start -->` and `<!-- isengard:final-check:end -->`. The sentence before it, about each ticket, stays.
- The line says either that the project's final check passed on commit `<short sha>`, or that it was skipped for commit `<short sha>`. Both ask for a review of the combined diff.
- It never holds the commands or their output, since a pull request may be public and either can name a server.
- Refreshing replaces what is between the markers and keeps all other text. Without the markers, it replaces the old sentence when that is there word for word, and otherwise adds the section at the end.
- In a project without `finalCheck`, the text is the same as today, byte for byte, and a refresh leaves an existing final-check section alone.

### 7. Two changes to the docs

- **A guide for managed computers**, `docs/agents/managed-computer.md`, linked from the engine README next to the Docker guide. It is generic and names no organisation, analyzer or internal tool. It covers:
  - `"sandbox": "no-sandbox"` in `config.local.json` when the organisation's settings force Claude Code's own sandbox, which can't run inside `seatbelt` (as the Docker guide already explains); what is lost, since agents then run with the developer's rights; and that trying to switch the organisation's setting off is not an option;
  - allow rules in Claude Code's settings: an agent has nobody to ask, so what isn't allowed is denied. The rules must cover reading, editing and writing files in the project, and the project's shell commands;
  - instruction files that Git ignores: list them in `copyToWorktree`, check the paths, since a missing one is skipped silently, and set `"projectLessons": "inbox"` if the lessons file is among them;
  - `setup` as an early test: a command that downloads one package, or reaches the model's address, stops the run before any agent starts and costs no tokens.
- **One sentence in the lesson review**, in step 4 of `.claude/skills/lesson-review/SKILL.md`: when the role file already says nearly the same thing, change that sentence and don't add another.

### 8. The README and earlier decisions

- "Finish", "Working on feature branches" and the config reference in `engine/README.md` describe the setting, the option and the changed order. "Finish" no longer says that the command takes no arguments.
- The vocabulary and ADR 0028 are committed with this spec.

## Testing Decisions

The main seam is `finish()` in `engine/test/finish.test.ts`: a throwaway Git repo with a bare remote and the fake publisher. `finalCheck` is a small script that writes a file outside the repo, so a test can see whether it ran, how often and in which order. No test needs an analyzer or the network.

- **Setting:** refused values, `finalCheck` without `featureBranch`, and the local file replacing the committed one. Prompts of every role are the same with and without it.
- **Nothing changes without it:** the existing tests pass unchanged, and the pull request text is identical.
- **Order:** the script doesn't run when a ticket is open, when the merge would conflict, or when the search for a pull request fails.
- **The folder:** ahead, behind, diverged, a changed file and an untracked file are each refused before the script runs. An ignored file isn't.
- **Pass:** a new pull request opens with the right commit. An open one is refreshed: the ticket list and the final-check line change, and text a person wrote stays. Pull requests without markers, with the old sentence and without it, are covered.
- **Fail:** the first failure stops the later commands, the exit code is 1, and the fake publisher received no opening and no edit.
- **A branch that moves:** the script itself pushes a commit to the remote. A move of the feature branch is refused, and a move of the base that now conflicts is refused.
- **Skip:** the option opens the pull request with the skipped line, also from a folder that doesn't match `origin`. It is refused without the setting. An unknown argument still gives the usage line.
- **The environment:** a variable set for `finish` reaches the script, and appears neither in Isengard's own output nor in the pull request.
- **By hand, before the release:** a real `isengard finish` in a throwaway GitHub repo with a script that passes, then fails, and Ctrl-C while it runs. With a real analyzer it can only be tried where one exists, so that check is listed with the others that wait for that computer and doesn't hold the release back.

## Out of Scope

- Running the final check on ticket pull requests, plans or merges.
- An agent that fixes what the final check finds.
- Projects that don't use feature branches.
- Knowing any analyzer: reading its report, turning its findings into tickets, or cleaning up what it keeps for old branches.
- A setting for the token, or loading an env file.
- Checking the feature as merged with the base branch. `finish` already warns when the feature is behind.
- Base branches other than the configured `baseBranch`.
- Showing the final check in Palantír or in the run records.
- New checks before a run for managed computers, a setting for extra instruction files, and a choice of Claude Code's permission mode.
- Standards that keep the analyzer's findings low from the start. These belong to the coding-standards kit.

## Release and Upgrades

Ships in a minor version of Isengard. No project needs a config change. A project that sets `finalCheck` needs the new version on every machine that runs it, because older versions refuse unknown keys. The two changes to the docs need no release.
