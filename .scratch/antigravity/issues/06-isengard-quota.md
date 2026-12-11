# 06: `isengard quota`

**What to build:** A new module `engine/src/quota.ts` and the command `isengard quota [--json]` in `engine/src/cli.ts` (spec, "Quotas"). For each provider the project lists (ticket 03; the one provider when there is no list), it shows its limits: a label, the part left (or unknown), when it resets, and when the figure was read. `--json` prints the same with a `schemaVersion` (1). A quota that can't be read is shown as unknown with the reason, and never makes the command fail; it never stops a run.

- Antigravity: `agy usage --json`, run on the host with the sign-in environment from ticket 04. Each group under `command.data.groups` is one limit. Without a sign-in, it is unknown and names `isengard login antigravity`.
- Claude Code: Isengard keeps the last limit event it saw in a Claude Code run's stream in `<Isengard's home>/quota/claude-code.json`, with the time it was seen. Recording is a wrapper on the Claude Code agent's `parseStreamLine`, like `withRunTotals` in `engine/src/agents.ts`, used by every run (`session.ts`, `merge.ts`, retros). Fields it does not recognise are ignored, and a missing percentage is shown as unknown, with the time of the last figure it saw (story 15).
- Other providers: unknown.

The text form is short enough to print above the question in ticket 07, which reuses the same function. The engine README documents the command, its JSON and where Claude Code's figure comes from.

**Blocked by:** 01, 03, 04

**Status:** ready-for-agent

- [ ] Ticket 01's real `usage.json` gives one limit per group with its label, part left and reset time
- [ ] A missing sign-in, a missing `agy` or a failing `agy usage` gives unknown with the reason, and the command still exits 0
- [ ] A Claude Code limit event in a run's stream is saved with its time; with no saved figure, or one with no percentage, Claude Code shows unknown with the time of the last one seen
- [ ] `--json` carries `schemaVersion` and the same figures
- [ ] The CLI usage and the engine README describe `isengard quota`
- [ ] Covered by tests on the real fixtures from ticket 01 (with a stand-in `agy`), through the CLI's arguments and the stream wrapper; `npm run typecheck` and `npm test` pass in `engine/`

## Comments

- If ticket 01 found no real Claude Code limit event, only the "unknown" case is claimed: the wrapper then cannot know which line to keep, so it is left out, Claude Code always shows unknown, and this ticket notes that under `## Comments` for a later ticket. The spec forbids building it on a guessed format.
