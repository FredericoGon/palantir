# 03: Warn before starting tickets on an assigned provider

**What to build:** Extend the manual `isengard run` path in `engine/src/session.ts` for sessions that resolve new tickets' providers without the terminal picker. Cover `--provider <name>`, `--provider alternate` and the implied single provider. After assignment, scope the advisory from 01 to providers of new tickets taken by the session. Use the same warning sentence as 02 and log once per affected provider before its first new ticket starts. Reuse readings already obtained for the alternate suggestion where available, and use the existing quota reader for providers without a reading. Keep advisory reads independent of the fresh checks for the roles that actually run.

Guard the output and any advisory-only reads for `--ignore-quota`, zero minimum, `--dry-run`, the watch and resume-only sessions. Use the existing new-ticket distinction (`ticketsNeedingChoice` in `engine/src/choice.ts`), so in a mixed session the provider of a resumed or paused ticket alone is irrelevant to the advisory. Preserve stop handling and the existing provider and quota preflight order for actual role runs.

**Blocked by:** 02

**Status:** done

- [x] An explicitly named provider, providers assigned by `alternate` and an implied single provider can show the warning in run output before the first new ticket starts on them. Multiple new tickets on a warned provider produce one warning, and interactive runs already warned in the picker produce no duplicate.
- [x] In a mixed session the new tickets still get their advisory and the resumed tickets keep their providers. The warning itself cannot block, pause or reassign a ticket.
- [x] Watch, resume-only, dry-run, zero minimum and `--ignore-quota` runs emit no fixer warning and perform no advisory-only quota reads. An unavailable reading leaves a manual start eligible for the usual preflight. A stop during an advisory read prevents a queued ticket from starting and releases the session's claim.
- [x] In `engine/test/choice.test.ts` and `engine/test/quota-check.test.ts`, exercise the run paths with fixed readings and a fake agent. Assert that the terminal output precedes agent start, verify reuse when alternate already has a reading, and cover a stop during an advisory read. Cover the mixed and resume-only cases and exercise an unattended watch with a fixture that would warn on a manual start. Run the focused run and watch tests and `npm run check` in `engine/`.

## Comments

Stories 4, 5 and 7–10. Use the selected batch after Isengard applies its session limit. The watch reaches the same session code with a watch context, so exercise its entry point even if no watch code changes.

Added `warnAssignedFixerQuotas` in `engine/src/adapters/assigned-fixer-advisory.ts` and called it from `runClaimed` in `engine/src/session.ts` after provider readiness/Docker/glossary checks and interrupt ownership, before ticket preflight and agent startup. `chooseProviders` now records whether the interactive picker already warned and carries forward readings already obtained by `chooseAlternate` (when reserve providers are configured) so those readings are reused without extra quota reads. Updated existing read-count assertions in `check-fixup.test.ts`, `codex-session-hold.test.ts`, `pause.test.ts`, and `quota-check.test.ts` to account for the independent pre-start advisory read on manual assigned runs. The focused suites, `cd engine && npm run check`, `cd engine && npm run typecheck`, and root `npm test` all passed.
