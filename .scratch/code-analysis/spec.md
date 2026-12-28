# Spec: a project can have every pull request analyzed before it opens

**Status:** ready-for-planner

It builds on ADR 0028 (the analysis), ADR 0016 (the check), ADR 0019 (feature branches) and ADR 0026 (merges). It uses the terms Analysis, Analysis fix-up, Check, Check fix-up, Final pull request and Feature branch in `CONTEXT.md`.

## Problem Statement

Some projects accept a pull request only when a code analyzer accepts it, for example on test coverage and on new problems. This holds for every pull request, however small, including a ticket's pull request into a feature branch. The analyzer needs a token.

Isengard doesn't know about the analyzer. It opens the pull request, the analyzer refuses it, and the developer has to start another round for something an agent could have fixed at once.

`check` is the wrong place for the analyzer. Agents run those commands themselves, many times per ticket, and would need the token.

Two smaller gaps came up with it. No guide says how to run Isengard on a managed computer, where the organisation decides some of the settings. And the lesson review can add a sentence to a role file that already says nearly the same thing.

## Solution

A project can add `analysis` to its Isengard config: the commands that send the code to its analyzer, and the names of the environment variables they need. A project without it works exactly as before.

**Before the code is written**, each agent that writes code is told that an analyzer will judge the change, and that the project's own instructions say what it asks for. **After it is written**, Isengard runs the project's `check` as today, and then the analysis. It does so before it pushes the branch or opens the pull request.

When the analyzer refuses the change, an agent gets the findings and fixes them, up to twice. If the analyzer still refuses it, the pull request opens as a draft. If the analyzer can't be reached, the pull request opens as usual and says that it wasn't analyzed.

Only Isengard runs the analysis, in a separate sandbox with no agent in it. The token goes to that sandbox and nowhere else.

The same holds when the fixer changes a pull request, when the merger writes code, and when `isengard finish` opens the final pull request.

## User Stories

1. As a developer, I want to set the analysis for one project, so that projects without an analyzer are not affected.
2. As a developer, I want to set it only on my machine, so that a project can use it without committing it.
3. As a developer, I want every ticket's work analyzed before its pull request opens, however small it is, so that the analyzer doesn't refuse it afterwards.
4. As a developer, I want agents to know about the analyzer before they write code, so that most changes pass the first time.
5. As a developer, I want Isengard to run it, and never an agent, so that no agent needs the token.
6. As a developer, I want to keep the token in a file that Git ignores, so that a watch that runs for days can use it.
7. As a developer, I want an agent to fix what the analyzer finds, so that I don't have to start another round myself.
8. As a developer, I want the number of fix-ups limited, so that a finding no agent can fix doesn't use up my tokens.
9. As a developer, I want a draft when the analyzer still refuses the change, so that the work isn't lost and nobody takes it for ready.
10. As a developer, I want the pull request to open when the analyzer can't be reached, and to say so, so that its problems don't stop my work.
11. As a developer, I want a fix analyzed before it is pushed, so that a pull request that passed doesn't start to fail.
12. As a developer, I want code the merger wrote analyzed before it is pushed, for the same reason.
13. As a developer, I want `isengard finish` to analyze the whole feature before the final pull request opens or changes, so that the team isn't asked to review something that can't be merged.
14. As a developer, I want to go ahead with `isengard finish` without the analysis, so that I decide when to accept a finding.
15. As a reviewer, I want the pull request to say whether the analysis passed and on which commit, so that I know what was analyzed.
16. As a developer, I want a mistake in the setting or a missing token refused before any agent starts, so that it costs no tokens.
17. As a developer whose quota runs low, I want the ticket to pause before an analysis fix-up, as it does before a check fix-up, so that the work can carry on later.
18. As a developer on a managed computer, I want one guide with the settings that matter there, so that I don't find each one through a failed run.
19. As the developer who runs lesson reviews, I want a repeated lesson merged into the existing sentence, so that role files stay short.

## Implementation Decisions

### 1. The setting

In `.isengard/config.json`, or in `config.local.json`, which replaces the whole key as usual:

```json
"analysis": {
  "commands": ["./scripts/analyze.sh"],
  "env": ["ANALYZER_TOKEN"],
  "unreachableExitCode": 75
}
```

- `commands` is required: a non-empty list of non-empty strings, validated like `check`.
- `env` is optional: names of environment variables, never values. An entry that isn't a valid variable name is refused, and the message doesn't repeat it, in case someone pasted a token.
- `unreachableExitCode` is optional: a whole number from 1 to 125. With this exit code a command says that it couldn't reach the analyzer.
- Unknown keys inside `analysis` are refused. There is no default, and Isengard never looks for an analyzer by itself. `analysis` works with and without `check`, and with and without `featureBranch`.

### 2. The token

- Isengard looks for each name in `env` in its own environment first, and then in `.isengard/analysis.env` in the project's main folder. That file has one `NAME=value` per line. Only the names listed are taken from it.
- Isengard refuses the file when Git tracks it or doesn't ignore it, and the message says which line to add to `.gitignore`. It also refuses a `copyToWorktree` entry that would copy the file to the agents.
- `run`, `watch`, `answer`, `fix`, `merge` and `finish` refuse to start when a name has no value. They name the variable and both places.
- The values go only into the analysis sandbox, through the `env` option that every Sandcastle sandbox provider has. `buildSandboxWithoutAgent` in `engine/src/agents.ts` gets a parameter for it. The ticket's sandbox, the sandbox of `check` and the agents' prompts never get them.
- Before Isengard keeps, prints or sends output from the analysis, it replaces each value with `***`.
- The README is plain about the limits. The code under analysis, which agents wrote, runs with the token present, for example in tests that measure coverage. So the token should only be allowed to submit an analysis and read its result. With `no-sandbox` there is no wall at all: agents run with the developer's rights and can read the file or a variable exported in the terminal. And a token never goes into a command's text or into `.sandcastle/.env`, because Sandcastle passes that file to the agents.

### 3. How one analysis runs

A new module, `engine/src/adapters/analysis.ts`, runs one analysis of one commit. The ticket pipeline, the fix, the merge and `finish` all use it.

- It opens a sandbox with no agent through `openCheckSandbox`, on a temporary branch at the commit, with the project's `setup`, `copyToWorktree` and package cache. It closes it with `closeDiscarding` and deletes the branch, as `base-check.ts` does. So it sees only committed work, and nothing it writes comes back.
- It uses the sandbox the project chose. ADR 0016's reason stands: these commands run code that no human has seen, so they don't run on the host unless the project chose `no-sandbox`.
- Commands run in order from the repository root, with the check's limit of 20 minutes each. The first one that doesn't pass stops the rest, because later commands usually depend on earlier ones.
- Besides the variables in `env`, the commands get `ISENGARD_BRANCH` (the real branch, not the temporary one), `ISENGARD_BASE` (the branch the pull request goes to) and `ISENGARD_COMMIT`, because analyzers compare a change with its base.
- Results of the check aren't carried over. Commands that need a coverage report produce it themselves.

The result is one of three:

| Result | When |
| --- | --- |
| `passed` | every command exited with 0 |
| `refused` | a command exited with any other code |
| `not-analyzed` | a command exited with `unreachableExitCode`, 126 or 127, a command ran out of time, or the sandbox couldn't be made ready. The reason is kept. |

Isengard can't recognise an unreachable analyzer by itself. Without `unreachableExitCode`, an analyzer that is down counts as `refused`. The README explains this, and says that a command must print its findings at the end of its output, since many analyzers print only a link by default. Isengard keeps the last 12,000 characters.

### 4. In the ticket's run

In `runTicket` in `engine/src/session.ts`, the analysis comes after a check that passed, for the same tickets: those with commits that are about to get a pull request, `done` or `ready-for-human`. When the check failed for good there is no analysis.

1. `passed` or `not-analyzed`: the pull request opens as it does today.
2. `refused`: the pipeline's last role gets an **analysis fix-up**. Isengard resumes its session with the findings.
3. When the fix-up left commits, the check runs again, then the analysis. When it left none, there is no new analysis, because the result would be the same.
4. There are at most two analysis fix-ups per ticket. They don't count as the check's one fix-up. If the check fails after the first one, the second is spent on that failure. If the check fails after the second one, the ticket ends as with any failed check.
5. Still `refused`: Isengard opens a draft, and the ticket ends `check-failed`. There is no new outcome, so everything that handles `check-failed` today, such as the fixer and the watch, handles this too.

Two attempts and not one, because tests added for coverage can bring new findings of their own.

The fix-up prompt sits next to `buildCheckFixUpPrompt` in `engine/src/roles.ts`. It tells the agent to fix the cause; not to silence a finding, exclude a file or lower a threshold; to write tests that check behaviour and don't only run lines; to leave the ticket's status alone; and to ask a Question when a finding needs a human's decision.

A low quota or a limit pauses the ticket before or during an analysis fix-up, as with a check fix-up. A paused ticket continues with the check and then the analysis. The number of analysis fix-ups used is kept with the pause and with a Question, so that continuing doesn't start again at zero.

Plans aren't analyzed. Their pull requests hold only ticket files.

### 5. What agents are told beforehand

- With `analysis` set, the prompts of the implementer, the reviewer, the fixer and the merger get one line in their context, next to `checkLine`: after their work Isengard has a code analyzer judge the change; they can't run it; so they follow the project's written standards, including any coverage target, from the start.
- The line never names the commands, the variables or the file.
- What the analyzer asks for belongs in the project's own instructions, which agents read already. The README says to write the coverage target there. Isengard has no setting for it.

### 6. Fixes

In `engine/src/adapters/fix-run.ts`, the same steps follow the fixer's check, before the push, when the fix left commits. The fixer does the analysis fix-ups. Still `refused` ends like a failed check: pushed, the summary comment, then a draft, `check-failed`.

`latestFailingCheck` in `engine/src/adapters/fix-check.ts` also finds an analysis that was refused, so that the next fix gets its output under the label `K`.

### 7. Merges

- When Git alone brings an accepted branch up to date, there is no analysis. Nobody wrote new code, both sides were analyzed already, and Isengard waits for the pull request's own checks before it merges.
- When the merger ran and left commits, its result is analyzed after its check passes and before the push. `refused` ends like a check that still fails after the merger: nothing is pushed or merged. There is no analysis fix-up.
- `not-analyzed` carries on with a warning.

### 8. The final pull request

In `engine/src/adapters/finish.ts`, the order becomes:

1. Everything `finish` refuses today, in today's order, then its warnings.
2. The search for an open final pull request, so that a problem with `gh` shows before a long analysis.
3. The analysis of the commit `origin/<feature branch>` points to. The developer's own folder doesn't matter and isn't touched. Its output is shown while it runs, with the values of `env` replaced.
4. A second fetch. If the feature branch moved, `finish` refuses and says to run it again. If the base branch moved, the ticket and merge checks of step 1 run again.
5. Opening or refreshing the pull request.

- `refused`: `finish` exits with 1. No pull request opens or changes. The message says so and gives the ways forward: a fix on the feature branch, or new tickets, then `isengard finish` again. No agent starts, because `finish` never starts one.
- `not-analyzed`: `finish` warns and goes ahead, and the pull request says so.
- `isengard finish --skip-analysis` goes ahead without steps 3 and 4. The pull request then says that the analysis was skipped. The option is refused in a project without `analysis`.
- `finish` still takes no claim, writes no run record and leaves no branch behind. Ctrl-C stops it, removes the sandbox and opens nothing.

### 9. What a pull request says

- With `analysis` set, a pull request says one of these: the analysis passed on commit `<short sha>`; it passed after a fix-up; it was refused; it wasn't completed; or, on a final pull request, it was skipped. A fix's summary comment says it for the commit it pushed.
- It never holds the commands, their output or the reason, since a pull request may be public and each of them can name a server. For a refusal it points to the local ticket record.
- On a final pull request the line sits between two hidden markers, `<!-- isengard:analysis:start -->` and `<!-- isengard:analysis:end -->`, and replaces the sentence "Isengard did not check the feature as a whole; rely on CI and a review of the combined diff." It still asks for a review of the combined diff. Refreshing replaces what is between the markers and keeps all other text. Without the markers, it replaces the old sentence when that is there word for word, and otherwise adds the section at the end.
- Without `analysis`, every text stays as it is today, byte for byte, and a refresh leaves an existing analysis section alone.

### 10. Records

- A ticket record gets an optional `analysis` object, built like `check`: `outcome` (`passed`, `fixed`, `refused` or `not-analyzed`) and `attempts`, each with its commit, its commands and, for one that didn't pass, the end of its output with the values replaced. Output stays in local records only.
- The run of a role that did an analysis fix-up is marked `analysisFixUp: true`, as `checkFixUp` is today.
- The live status gets an optional `analysis` field, shaped like `check`.

### 11. Two changes to the docs

- **A guide for managed computers**, `docs/agents/managed-computer.md`, linked from the engine README next to the Docker guide. It is generic and names no organisation, analyzer or internal tool. It covers:
  - `"sandbox": "no-sandbox"` in `config.local.json` when the organisation's settings force Claude Code's own sandbox, which can't run inside `seatbelt` (as the Docker guide already explains); what is lost, since agents then run with the developer's rights; and that trying to switch the organisation's setting off is not an option;
  - allow rules in Claude Code's settings: an agent has nobody to ask, so what isn't allowed is denied. The rules must cover reading, editing and writing files in the project, and the project's shell commands;
  - instruction files that Git ignores: list them in `copyToWorktree`, check the paths, since a missing one is skipped silently, and set `"projectLessons": "inbox"` if the lessons file is among them;
  - `setup` as an early test: a command that downloads one package, or reaches the model's address, stops the run before any agent starts and costs no tokens.
- **One sentence in the lesson review**, in step 4 of `.claude/skills/lesson-review/SKILL.md`: when the role file already says nearly the same thing, change that sentence and don't add another.

### 12. The README and earlier decisions

- `engine/README.md` gets a section "Analysis" after "Check". "Config", "Merge", "Fix", "Finish" and "One pull request per feature" mention it where the behaviour changes. "Finish" no longer says that the command takes no arguments.
- The vocabulary, ADR 0028 and the pointers to it in ADRs 0016, 0019 and 0026 are committed with this spec.

## Testing Decisions

No test needs an analyzer or the network. The analysis command is a small script that writes to a file outside the repo which variables and which commit it saw, and exits with a code the test chooses for each call.

- **The setting and the token** (config tests): refused values, the local file replacing the key, a missing value refused before any agent starts, the environment winning over the file, and a file that Git tracks, doesn't ignore, or would be copied to the agents.
- **One analysis:** the three results, including 126, 127, a timeout and a failing `setup`; the first failure stopping the rest; an uncommitted file not being seen; and no worktree or branch left behind after a pass, a failure or an interruption.
- **The token stays put:** the script prints the value. It appears in no prompt, record, log, live status, pull request or comment. The ticket's sandbox doesn't get the variable. Each sandbox provider is given `env` only for the analysis.
- **The ticket's run**, through the existing session tests with fake agents: a pass at once; a pass after one and after two fix-ups; a refusal after two; a fix-up without commits; a check that fails after a fix-up; a `ready-for-human` ticket; a pause and a Question before the second fix-up; no analysis after a failed check or for a plan; and a project with `analysis` and no `check`.
- **Fix and merge:** a fix that is refused is pushed and becomes a draft, and the next fix gets the output. A Git-only update isn't analyzed. A refused merger result isn't pushed.
- **Finish**, in `engine/test/finish.test.ts` with the fake publisher: the quick refusals come before the script runs; a refusal opens and edits nothing; the commit on `origin` is analyzed even when the folder differs; branches that move meanwhile; `--skip-analysis`; and refreshing pull requests with the markers, with the old sentence and with neither.
- **Nothing changes without it:** the existing tests pass unchanged, and prompts and pull request texts are identical.
- **By hand, before the release:** one ticket, one fix and one `finish` in a throwaway GitHub repo, with a script that refuses once and then passes, in `bwrap` and in `no-sandbox`. A real analyzer can only be tried where one exists. That check is listed with the others that wait for that computer and doesn't hold the release back.

## Out of Scope

- Knowing any analyzer: calling its API, reading its report, or cleaning up what it keeps for old branches. The project's command does that.
- Agents running the analysis themselves.
- Analyzing plans, or updates that Git makes alone.
- An agent that fixes what the analysis of the final pull request finds.
- A setting for the number of fix-ups, the time limit or a coverage target.
- The approval by another person that a protected branch may ask for. Isengard already leaves the final pull request to people.
- Showing the analysis in Palantír.
- New checks of a managed computer's settings before a run, a setting for extra instruction files, and a choice of Claude Code's permission mode.
- Standards that keep the analyzer's findings low from the start. These belong to the coding-standards kit.

## Release and Upgrades

Ships in a minor version of Isengard. No project needs a config change. A project that sets `analysis` needs the new version on every machine that runs it, because older versions refuse unknown keys. The two changes to the docs need no release.
