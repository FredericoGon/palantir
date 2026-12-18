# 02: Isengard runs the check before a ticket's pull request

**What to build:** when the project has `check` (ticket 01), Isengard runs every command inside the ticket's sandbox before it opens the ticket's pull request, and records the result. A failing check opens a draft pull request naming the failing commands, and the ticket ends `check-failed`. No fix-up yet: that is ticket 03. See the spec's "When and where it runs", "Results" and "Records".

When it runs, in `runTicket` (`engine/src/session.ts`):

- Only for a ticket (never a plan) whose pipeline ended with commits, no Question and no pause, and whose status on its branch is `done` or `ready-for-human`. Not for `asked`, `blocked`, `no-commits`, `failed` or `paused` tickets, and not in `isengard merge`.
- After the last role and its retro, before `sandbox.close()`, so the status has to be read on the branch before the sandbox closes.
- Through the sandbox's `exec` (Sandcastle's `Sandbox.exec(command, options)`, which runs from the sandbox's repository root by default and returns `{ stdout, stderr, exitCode }` without throwing), with `setup` and `copyToWorktree` already applied. Never on the host.
- Every command runs in order, even after one fails. A non-zero exit fails the command. Each command has a fixed 20-minute timeout; a timeout fails the command, its `exitCode` is `null`, `timedOut` is `true`, and its output says it timed out. Sandcastle's `exec` has no timeout option, so the implementer chooses how to enforce it; tests inject a short timeout through a test-only option of `RunOptions`, as `idleTimeoutSeconds` is.
- The console and the live status say the check is running, then its result (passed, or which commands failed). The live status never carries command output.

Results:

- Check passes: the pull request opens as today (draft for `ready-for-human`).
- Check fails: a draft pull request opens. Its body says the check failed, names each failing command, and points to the local ticket record (`.isengard/runs.jsonl`) for the output. It never holds any command output. The ticket's outcome is `check-failed`, with the pull request link.
- The session summary has its own section for `check-failed` tickets, with their pull request links.

Records (`engine/src/records.ts`):

- `TicketOutcome` and the session's `Outcome` gain `check-failed`.
- The ticket record gains `check` whenever the check ran: `outcome` (`passed`, `fixed` or `failed`) and `attempts`, a list of one or two attempts. Each attempt is `{ commands: [...] }`, each command `{ command, exitCode, timedOut, durationMs }`, plus `output` (the last 4,000 characters of its stdout and stderr together) for failing commands only. In this ticket there is one attempt, and the outcome is `passed` or `failed`; `fixed` comes with ticket 03.
- `RECORD_SCHEMA_VERSION` goes from 8 to 9, and records of earlier versions are still read.
- Output stays in the local records: never in a pull request body, a commit or the live status.

Put the pure rules (the record's outcome from its attempts, the output tail, the pull request body) in the engine's `core` layer with their own tests, and the running of commands in the sandbox in an adapter, as `engine/src/core/failure.ts` and `engine/src/adapters/run-failure.ts` do.

The engine README describes when and where the check runs, the `check-failed` outcome and the record fields.

**Blocked by:** 01

**Status:** done

- [x] Without `check`, a ticket's pull request, records, summary and console output are exactly as before, and the ticket record has no `check`
- [x] With a passing check, the pull request opens as before and the ticket record has `check.outcome: "passed"` with one attempt listing each command, its exit code, `timedOut: false` and duration, and no output
- [x] With a failing check, a draft pull request opens; its body says the check failed, names each failing command and points to the ticket record, and holds none of the commands' output
- [x] That ticket's record has outcome `check-failed`, the pull request link, and `check.outcome: "failed"` with the last 4,000 characters of each failing command's output
- [x] With several commands of which the first fails, every command runs, in order, and each is recorded
- [x] A command that runs past the timeout fails, with `exitCode: null`, `timedOut: true` and output that says it timed out
- [x] The commands run in the sandbox from the repository root, after `setup`
- [x] A `ready-for-human` ticket with a passing check gets its draft pull request as before; a plan, and a ticket that ends `asked`, `blocked`, `no-commits`, `failed` or `paused`, never run the check
- [x] The console and the live status say the check is running and then its result; the session summary lists `check-failed` tickets in their own section with their links
- [x] `RECORD_SCHEMA_VERSION` is 9, and records of versions 1 to 8 are still read
- [x] The engine README covers the check's timing, place, outcome and record fields
- [x] Tests go through `run()` with a throwaway git repo and bare remote, fake agents, a fake publisher, `noSandbox()`, and a `check` of small shell commands whose result the test controls, as in `engine/test/run.test.ts`; the pull-request body test checks that no command output appears; `npm run check`, `npm run typecheck` and `npm test` pass in `engine/`, and `npm test` passes at the root

## Comments

- The spec does not give the nesting of an attempt. I chose `{ commands: [...] }` so an attempt can gain fields later without breaking readers. The reviewer should confirm before records are released.
- The spec says the record gains `check` "when the project has one". I read it as whenever the check ran in that pipeline, since a plan or a `failed` ticket has nothing to record. With a fix-up (ticket 03) that ends `asked` or `blocked`, the record keeps the attempts that ran, and `outcome` comes from the last one.
- The spec's draft pull request body says "after one fix-up". The fix-up arrives in ticket 03, which updates the wording.
- Timeout enforcement: `runCheckAttempt` enforces the 20-minute timeout (overridable via `RunOptions.checkTimeoutSeconds` for tests) with a JS timer plus a sandbox-side GNU `timeout` guard slightly past it so timed-out commands and their child processes are killed cleanly on Linux/Docker/bwrap while falling back to plain `sh -c` where GNU `timeout` is absent.
- Live status: added optional `check: { state: "running" | "passed" | "failed", failedCommands?: string[] }` on `current` and `finished` entries (omitted when no check ran, keeping `STATUS_SCHEMA_VERSION` at 2 and never carrying command output) and set `current.role = "check"` while running.
- Session summary: the "Draft pull requests opened (check failed)" section appears only when `check` is configured or a ticket ended `check-failed`, keeping summary output unchanged for projects without `check`.
