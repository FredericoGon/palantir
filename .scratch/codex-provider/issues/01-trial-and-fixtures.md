# 01: Trial the isolated Codex sign-in and capture fixtures

**What to build:** In a throwaway project on Linux, use Codex with a ChatGPT sign-in in its own scratch `CODEX_HOME` and a scratch `ISENGARD_HOME`. Use the spec's checked versions (Codex CLI 0.180.0 and Sandcastle 0.15.0) or record the versions actually used. This trial gates all other tickets under ADR 0022. Do the trial in this order.

1. Run Codex in a real `bwrap` sandbox with its sign-in folder mounted writable, and make a commit.
2. Force a renewal inside the sandbox. Confirm that the saved `auth.json` changed and that a second sandbox, an `account/rateLimits/read` quota reading and the developer's own Codex all still work.
3. Resume the agent session in a new sandbox.
4. Save the real run stream, a session file's `rate_limits`, and the reply to `account/rateLimits/read` under `engine/test/fixtures/codex/`. Capture a reached-limit stream if one can be had. Replace identifying values with consistent stand-ins before saving. Keep sign-ins and credentials out of fixtures and notes. Write a fixture README with the source, versions, date and what was removed or could not be captured.
5. Record what Codex added to the commit message and whether the settings in the spec work, including file-based credentials, ChatGPT-only sign-in and the `CLAUDE.md` fallback. Give the subsequent tickets the observed setting names, values and invocation details.

Add the trial results to the feature spec. If a renewal is lost or a later run is refused, reopen ADR 0022 and leave this ticket open, keeping its dependents blocked.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] The spec records the sandbox and commit result, saved renewal, second sandbox, quota reading, independent developer sign-in and cross-sandbox resume
- [x] The fixture directory contains the required real stream, session quota and app-server reply. The README identifies the reached-limit fixture or records that one could not be obtained
- [x] The spec records the observed attribution and settings behaviour, with no identifiable account details, paths, IDs or credentials in the committed results
- [x] The developer carries out the ordered real `bwrap` trial and marks the ticket done only after the required trial passes

## Comments

Done on 2026-12-24 with `codex-cli` 0.180.0 and Sandcastle 0.15.0. The results are in the spec, under "What was checked", and the fixtures in `engine/test/fixtures/codex/`. No limit was reached, so there is no fixture for one. The renewal was asked for through `codex app-server`; changing the file's `last_refresh` date did not make `codex exec` renew by itself.
