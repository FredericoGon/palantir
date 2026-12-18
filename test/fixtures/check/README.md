# Check gate fixtures

Schema version 9 records and schema version 5 `isengard tickets --json` output written by this branch's Isengard engine against throwaway git repositories with scripted agents and a no-op publisher, for Palantír's tests. Any home folder path was replaced with `/home/dev` and project names are made up.

Scenarios:

- `projects/demo-check/` (`.isengard/config.json` sets `check`):
  1. `demo/01`: check passes on the first try (`outcome: "done"`, `check.outcome: "passed"`).
  2. `demo/02`: check fails on the first try (recording failing command output in `attempts[0]`), the reviewer's check fix-up fixes it, and the second check passes (`outcome: "done"`, `check.outcome: "fixed"`).
  3. `demo/03`: check fails on both tries (recording failing command output in both attempts) and opens a draft pull request (`outcome: "check-failed"`, `check.outcome: "failed"`, `state: "check-failed"` with `pullRequest` in `tickets.json`).
  4. `demo/04`: fresh `ready` ticket that has not run.
- `projects/demo-no-check/` (no `check` configured):
  1. `demo/01`: finished ticket (`outcome: "done"`) whose schema version 9 record has no `check`.
