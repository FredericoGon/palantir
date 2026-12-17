# Paused work fixtures

Schema version 8 records, schema version 4 `isengard tickets --json` output, and live status files written by this repo's Isengard engine against throwaway git repositories with scripted agents and a no-op publisher, for Palantír's tests.

Scenarios:

- `projects/demo-paused/` (two providers: `claude-code`, `antigravity`):
  1. `demo/01`: paused at `reviewer` on `antigravity` after the reviewer hit `limit-reached` (`2026-12-15T20:57:00.000Z`).
  2. `demo/02`: paused at `reviewer` on `claude-code` before the reviewer started because quota was low (`4%`, resets `2026-12-16T08:05:00.000Z`).
  3. `demo/03`: paused at `reviewer` on `claude-code` before the reviewer started because quota was low with an unknown reset time.
  4. `demo/04`: fresh `ready` ticket.
  5. `demo/05`: paused at `reviewer`, then continued and finished (`done`, awaiting review).
  6. `planhit`: paused plan (`reviewer` hit `limit-reached`).
  7. `planlow`: paused plan (`reviewer` never started because quota was low).
  8. `planready`: ready plan (`ready-for-planner`).
- `projects/session-quota-skip/`: live status from `run()` that skipped `feat/01` because Antigravity's quota was low.
- `projects/watch-quota-skip/`: live status captured from `watch()` (`maxChecks: 2`) that skipped `feat/01` because Antigravity's quota was low.
