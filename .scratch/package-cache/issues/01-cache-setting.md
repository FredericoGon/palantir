# 01: Read the package cache setting

**What to build:** Add `packageCache` to `Config`, `DEFAULTS` and `loadConfig` in `engine/src/config.ts`. The optional key in `.isengard/config.json` defaults to `false` and accepts only a boolean, like `retro`. The existing shallow merge lets `.isengard/config.local.json` replace it, including with `false`. Add an I/O-free eligibility decision in a new `engine/src/core/` package cache module for the session code to call when about to use a sandbox. In order, a disabled setting is silent, a sandbox other than `bwrap` or `docker` gets a line saying the setting has no effect, and a project with an empty `setup` and no `check` gets a line saying it has nothing to fill. The session integrations own emitting each line once and continuing. This ticket establishes configuration and eligibility without starting a fill. Covers stories 1, 10 and 12 with the subsequent command integrations.

**Blocked by:** None

**Status:** done

**Size:** small

- [x] An omitted or false key leaves package cache use disabled. An explicit local value replaces the committed value.
- [x] Config loading refuses a non-boolean effective value using the existing config error conventions.
- [x] The eligibility result distinguishes disabled, unsupported sandbox, no commands and eligible. Both supported sandbox names are eligible when commands are present.
- [x] Extend the config tests in `engine/test/project-config.test.ts` and cover the eligibility outcomes with core unit tests. Run `npm run check` in `engine/`.

## Comments

The eligibility decision returns a result with a `kind` and includes a message for
unsupported sandboxes and projects with no commands. Session callers can use that
message directly when they integrate the decision.

The engine check and root test suite passed.
