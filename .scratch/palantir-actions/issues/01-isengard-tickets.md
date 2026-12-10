# 01: `isengard tickets` lists every ticket with its readiness and why

**What to build:** A new read-only command, `isengard tickets [--json]` (spec, "`isengard tickets --json`"). It prints one JSON object: `schemaVersion`, `base`, `source` (`local` or `origin`), and `features`, each with `slug`, `specPath` (relative to the project, or null) and `tickets`. Each ticket has `id`, `path`, `title`, `status` (its `Status:` line), `blockedBy` (ids), `ready` and `state`, one of `ready`, `blocked`, `waiting-for-answer`, `answered`, `awaiting-review`, `done`, `not-for-agent`, `skipped`, with `reason` (null when ready). Readiness is worked out exactly as the next session would: from `.isengard/base/` and `origin/<base>` while a watch is alive, otherwise from the project folder and the local base, with the same skips `isengard run` and the watch apply, and reasons in the same words. It changes nothing: no fetch, no records, no live status. Without `--json` it prints a readable list grouped by feature.

**Blocked by:** none

**Status:** ready-for-agent

- [ ] `isengard tickets --json` lists every feature and ticket, including tickets that have never run, with the fields above
- [ ] Each of the eight states appears with its reason in the same words a session logs
- [ ] While a watch is alive it reads `.isengard/base/` and `origin/<base>`; otherwise the project folder and the local base
- [ ] It writes nothing and fetches nothing
- [ ] `isengard tickets` without `--json` prints a readable list
- [ ] The engine README describes the command and its JSON
- [ ] Tested through a `tickets()` entry point with a temporary `ISENGARD_HOME` and a local bare remote, covering every state
