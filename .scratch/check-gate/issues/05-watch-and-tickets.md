# 05: The watch and `isengard tickets` know `check-failed`

**What to build:** a `check-failed` ticket waits for a human. The watch never retries it on its own, and `isengard tickets` shows it with its pull request. See the spec's "The watch, `isengard tickets` and Palantír".

- `engine/src/core/watch.ts`: `check-failed` joins the outcomes that need a human (`HUMAN_OUTCOMES`), so it is treated like `blocked`: left alone until the ticket changes on the remote or a human runs `isengard retry`, with the same "needs a human after check-failed" reason. `watchSkip` in `engine/src/session.ts` reads the ticket blob for it as it does for `blocked`.
- `engine/src/tickets.ts`: a ticket whose branch exists and whose latest outcome is `check-failed` is skipped with a reason that says its check failed and names its draft pull request, not as "awaiting review".
- `engine/src/overview.ts`: `TICKET_STATES` gains `check-failed`. `TicketEntry` gains `pullRequest: string | null`, set from the latest ticket record for a `check-failed` ticket and `null` otherwise. `TICKETS_SCHEMA_VERSION` goes from 4 to 5. The text output shows the state and the pull request link. `isengard tickets` still makes no network calls.
- The engine README's passages on the watch and on `isengard tickets` match.

**Blocked by:** 02

**Status:** done

- [x] A watch leaves a `check-failed` ticket alone, with a reason saying it needs a human, and starts it again after the ticket changes on the remote or `isengard retry`
- [x] `isengard run` skips a `check-failed` ticket with a reason that names its pull request
- [x] `isengard tickets` shows the ticket as `check-failed` with its pull request link, and `--json` has the state and `pullRequest`, with `schemaVersion` 5
- [x] Other tickets' entries have `pullRequest: null` and are otherwise unchanged
- [x] The engine README describes the watch's handling and the new state and field
- [x] Rules are tested in `engine/test/core-watch.test.ts`, and the commands through records a `check-failed` pipeline really wrote, as in `engine/test/tickets.test.ts` and `engine/test/watch.test.ts`; `npm run check`, `npm run typecheck` and `npm test` pass in `engine/`, and `npm test` passes at the root

## Comments

- The spec doesn't name the `--json` field. I chose `pullRequest`, `null` except on `check-failed` tickets, so the schema change stays small.
- While a watch is alive, `isengard tickets` still reports a `check-failed` ticket whose branch exists in state `check-failed` with its `pullRequest` link (matching how `paused` tickets bypass the watch's skip in the overview); once its branch is deleted, the watch's `needs a human after check-failed` skip takes over in `skipped` state until the ticket changes on `origin/<base>` or `isengard retry` is run.
