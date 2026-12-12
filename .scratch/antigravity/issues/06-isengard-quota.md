# 06: `isengard quota`

**What to build:** A new module `engine/src/quota.ts` and the command `isengard quota [--json]` in `engine/src/cli.ts` (spec, "Quotas"). For each provider the project lists (ticket 03; the one provider when there is no list), it shows its limits: a label, the part left (or unknown), when it resets, and when the figure was read. `--json` prints the same with a `schemaVersion` (1). A quota that can't be read is shown as unknown with the reason, and never makes the command fail; it never stops a run.

- Antigravity: `agy usage --json`, run on the host with the sign-in environment from ticket 04. Each bucket of each group under `command.data.groups` is one limit (a weekly and a 5-hour one per group), labelled with the group and bucket names. Without a sign-in, it is unknown and names `isengard login antigravity`.
- Claude Code: Isengard keeps the last limit event it saw in a Claude Code run's stream in `<Isengard's home>/quota/claude-code.json`, with the time it was seen. Recording is a wrapper on the Claude Code agent's `parseStreamLine`, like `withRunTotals` in `engine/src/agents.ts`, used by every run (`session.ts`, `merge.ts`, retros). Fields it does not recognise are ignored, and a missing percentage is shown as unknown, with the time of the last figure it saw (story 15).
- Other providers: unknown.

The text form is short enough to print above the question in ticket 07, which reuses the same function. The engine README documents the command, its JSON and where Claude Code's figure comes from.

**Blocked by:** 01, 03, 04

**Status:** done

- [x] Ticket 01's real `usage.json` gives one limit per bucket of each group (weekly and 5-hour), with its label, part left and reset time, and a bucket with no `reset_time` shows the reset as unknown
- [x] Ticket 01's real `claude-code-limit-event.jsonl` gives Claude Code's limits: the five-hour and seven-day windows from `unifiedWindows`, part left as 1 − `utilization`, reset from `resetsAt` (Unix seconds)
- [x] A missing sign-in, a missing `agy` or a failing `agy usage` gives unknown with the reason, and the command still exits 0
- [x] A Claude Code limit event in a run's stream is saved with its time; with no saved figure, or one with no percentage, Claude Code shows unknown with the time of the last one seen
- [x] `--json` carries `schemaVersion` and the same figures
- [x] The CLI usage and the engine README describe `isengard quota`
- [x] Covered by tests on the real fixtures from ticket 01 (with a stand-in `agy`), through the CLI's arguments and the stream wrapper; `npm run typecheck` and `npm test` pass in `engine/`

## Comments

- Ticket 01 captured a real Claude Code limit event: a `rate_limit_event` line with `rate_limit_info` (see `engine/test/fixtures/antigravity/README.md`). The wrapper keeps the last such line. Fields not in that fixture are ignored.

- Decisions: the saved Claude Code file holds the raw `rate_limit_info` and `seenAt`; the wrapper `withQuotaRecording` is applied next to `withRunTotals` in `session.ts`, `merge.ts` and `retro.ts` (the planner runs through the session). `formatQuotas` and `readQuotas(providers)` are exported for ticket 07. Part left is rounded to four decimals. If the saved event has no `unifiedWindows`, its top-level `rateLimitType` is shown as one limit (unknown percentage when absent).
- Not checked against a real host: `agy usage --json` is tested through a stand-in `agy` printing the real fixture, and the wrapper through the real limit-event line; a human may run `isengard quota` once with a real sign-in.
- Fixed in review: a Claude Code limit whose reset time has passed since the figure was seen is shown as unknown, with `note` "reset since this figure was seen", instead of the old part left. Tests that depend on the fixture's real reset dates read the quotas with a fixed time.
