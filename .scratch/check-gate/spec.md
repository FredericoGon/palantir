# Spec: Isengard runs the project's check before it opens a pull request

**Status:** ready-for-planner

Idea #111. The decision behind it is ADR 0016. It builds on ADR 0006 (retros), ADR 0007 (Questions), ADR 0008 (the watch), ADR 0014 (pausing on a low quota) and the Númenor repo's ADR 0007 (one check command). It uses the terms Check, Check fix-up, Ticket record, Run record, Pipeline and Paused in `CONTEXT.md`.

## Problem Statement

Projects that adopt a coding-standards kit have one check command (format, lint, types, import rules, tests). Agents run it only because the project's guidance tells them to. A run can still open a pull request whose check fails, and the developer only finds out in review, after the agents' work is "done".

## Solution

A project lists its check commands in its Isengard config. Before Isengard opens a ticket's pull request, it runs every command inside the ticket's sandbox. A failing check gets one fix-up by the last role, then a second check. If that check also fails, the pull request opens as a draft, naming the failing commands, and the ticket ends `check-failed`. A normal pull request never opens on a failing check.

## User Stories

- As a developer, I list `"check": ["npm run check"]` in `.isengard/config.json`, and every ticket's pull request has passed it.
- As a developer with the check in a subfolder, I list several commands, such as `["cd engine && npm run check", "npm test"]`, run in order from the repository root.
- As a developer without `check`, nothing changes.
- As a developer, I can set `check` in `.isengard/config.local.json` for one machine only.
- As a developer, agents are told the exact commands, so they run what the gate runs before they finish.
- As a developer, when an agent leaves a failing check, the last role fixes it once without my help, and I get a normal pull request.
- As a developer, when the fix-up doesn't make the check pass, I get a draft pull request that names the failing commands, and the ticket shows `check-failed` in Palantír with a link to it.
- As a developer, I can read each check's commands, exit codes, durations and the end of every failing output in the local ticket record.
- As a developer with a public repository, failing output never appears in a pull request.
- As a developer running a watch, a `check-failed` ticket waits for me and is never retried on its own.
- As a developer, a fix-up that would start with a low quota pauses the ticket, and continuing it runs the check again first.

## Implementation Decisions

### Declaring the check

- A new optional key `check` in `.isengard/config.json`: a non-empty list of non-empty shell command strings. Anything else is refused when the config loads, naming the key and the problem. `config.local.json` may set it too and overrides it, as for other keys.
- No `check`: no gate, no record field, no prompt line. Isengard never finds a check by itself.

### When and where it runs

- Only for a ticket whose pipeline ended with the ticket `done` or `ready-for-human` on its branch, about to get a pull request. Not for plans, merges, `asked`, `blocked`, `no-commits`, `failed` or `paused` tickets.
- After the last role and its retro, so the tree that is checked is the tree that is pushed, and before the sandbox closes.
- Inside the ticket's sandbox through Sandcastle's `exec`, from the repository root, with the project's `setup` and `copyToWorktree` already applied. Never on the host.
- Every command runs, even after one fails, so the fix-up sees every failure at once. A non-zero exit fails the command. Each command has a fixed 20-minute timeout; a timeout fails the command, and its output says it timed out.
- The live status and the console say the check is running, then its result.

### The fix-up

- When the check fails, the last role of the pipeline (normally the reviewer) runs once more. It resumes that role's agent session with a prompt that lists every failing command with the end of its output and asks it to make the check pass without loosening the project's standards. When the provider cannot resume, or no session id was captured, it starts fresh with the same prompt and the ticket text (`start: fresh` with `startReason`), as a resumed Question does.
- The fix-up is checked against the quota first, like any later role. A low quota pauses the ticket at that role, recorded as for any pause. Continuing the paused ticket runs the check again before anything else, and only then the fix-up if it still fails.
- It has its own run record, with the role's name and `checkFixUp: true`, and its own retro.
- After the fix-up, Isengard reads the ticket's status on the branch again. A Question ends the ticket `asked`, and the check runs again when it resumes. Any status other than `done` or `ready-for-human` ends it `blocked`. Otherwise the check runs a second time.
- If a fix-up run fails or hits a limit, the ticket ends as a failure of a later role does today (`failed`, or `paused` on a limit), with its branch kept.
- Only one fix-up per pipeline. A resume after an answer or a pause starts with a fresh allowance.

### Results

- Check passes the first time: the pull request opens as today.
- Check fails, fix-up, check passes: the pull request opens as today (draft for `ready-for-human`).
- Check still fails: a draft pull request opens. Its body says the check failed after one fix-up, names each failing command, and points to the local ticket record for the output. The ticket record's outcome is `check-failed`, with the pull request link.
- The session summary lists `check-failed` tickets in their own section, with the pull request link.

### Records

- The ticket record gains `check` when the project has one: `outcome` (`passed`, `fixed` or `failed`) and `attempts`, a list of one or two attempts. Each attempt lists each command with `command`, `exitCode` (`null` on a timeout), `timedOut` and `durationMs`, and `output` (the last 4,000 characters of stdout and stderr together) for failing commands only.
- The run record of a fix-up gains `checkFixUp: true`.
- The ticket outcome list gains `check-failed`. Bump the record schema version and keep reading older records.
- Output stays in the local records. It never goes into a pull request body, a commit or the live status.

### Prompts

- When `check` is set, each role's prompt says which commands Isengard will run before opening the pull request, and to run them before finishing. The role files' generic line about the project's checks stays for projects without `check`.

### The watch, `isengard tickets` and Palantír

- The watch treats `check-failed` like `blocked`: it needs a human, and is never retried on its own.
- `isengard tickets` shows `check-failed` tickets with their pull request.
- Palantír shows a `check-failed` chip with the pull request link, and a small passed, fixed or failed marker on every finished ticket whose record has a `check`. Palantír doesn't show the output.

### Documentation

- The engine README documents `check`, when and where it runs, the fix-up, the outcome, the record fields and the watch's handling.
- `docs/agents/working-on-palantir.md`: this repo's own config gains `check`.

### Rollout

- Release as Isengard 0.15.0 (a new config key and outcome), with the developer's 2FA.
- Trial in a throwaway project: one ticket whose check fails first and passes after the fix-up, and one whose check still fails, to see the draft pull request and the `check-failed` chip in Palantír.
- Upgrade this repo with `"check": ["cd engine && npm run check", "npm test"]`, numenor and Project B with `"check": ["npm run check"]`. Project A gets the version bump only (it has no check script).
- Then one real ticket in a project with the gate.

## Testing Decisions

- **The main seam is the commands**, as in the existing tests: a throwaway git repo with a bare remote, fake agents, a fake publisher, `noSandbox()`, and a project whose `check` is a small shell command whose result the test controls (for example, it passes only once a file the fix-up writes exists).
- Tests check what a developer can see: whether the pull request opened, as a draft or not, its body, the records, the summary and what was printed.
- Cases: no `check`; passes first time; fails then fixed; still fails; several commands with one failing (all run); a timeout (with a short timeout injected by the test); fix-up asks a Question; fix-up sets another status; fix-up on a provider that cannot resume; low quota before the fix-up, then continuing; a `ready-for-human` ticket; a plan (no check).
- Config tests: valid lists, an empty list, non-strings, and `config.local.json` overriding.
- The pull-request body test checks that no command output appears in it.
- Palantír's tests cover the `check-failed` chip, the marker, and records without `check`.

## Out of Scope

- Running the check for plans or for the merger.
- More than one fix-up, or a configurable number of them.
- A configurable timeout.
- Finding a project's check by itself.
- Showing check output in Palantír.
- Running the check on the host.
- Running the check after each role, rather than once at the end.
