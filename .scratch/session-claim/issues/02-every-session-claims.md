# 02: `plan`, `merge`, `watch` and `answer` claim the project too

**What to build:** every command that starts a session or a watch uses the claim from ticket 01, so no two of them can overlap in one project. A watch holds one claim from start to stop. Whether a project is busy comes from the claim everywhere in Isengard, and the old check of the live status is gone. See the spec's "Who claims", "What the developer sees" and "What changes around it".

**Blocked by:** 01

**Status:** done

- [x] `isengard plan`, `merge` and `watch` claim when the spec says, and refuse with its messages while the project is held, ahead of their other refusals
- [x] `isengard run`, `plan`, `merge` and a second `watch` are refused while a watch is alive, between its checks included
- [x] A watch's sessions, and a merge resumed by a run or a watch, work under the claim already held and don't give it up
- [x] `isengard answer` on a ticket records the answer and starts nothing while the project is held, with today's two lines; otherwise it holds the claim from before the commit until the resumed session ends
- [x] `isengard answer` on a spec is refused while the project is held, writing nothing
- [x] `isengard answer --no-resume` records the answer in both cases and never claims
- [x] The claim is gone after each command ends, whether it finished, refused, failed or was interrupted
- [x] A watch that was killed blocks nothing: the next command takes over with the line in the spec
- [x] `isengard stop` and `isengard tickets` find a session or a watch from the claim, and nothing in the engine decides that a project is busy from the live status
- [x] `isengard tickets`, `quota` and `retry` work while the project is held
- [x] The live status format and Palantír are unchanged, and `npm test` passes at the root
- [x] Existing tests that faked a running session through the live status hold a claim instead
- [x] The engine README's passages on answering, watching, planning, merging and stopping match, and none says a running session is found in `status.json`
- [x] `npm run check`, `npm run typecheck` and `npm test` pass in `engine/`

## Comments

- `answer` on a ticket that is held tells a watch's holder (`A watch is running ...; it will resume <ticket> at its next check.`) from any other holder by reading the claim right after the refused take; a holder that ends in between is not retried, and the answer is then recorded only.
- `merge` and `plan` take their claim after the ticket or feature name is checked and the configuration read, but before provider, git-version, fetch, pull-request and preflight checks. `plan` no longer reports a held project from `planRefusal`.
- `watch` checks its options and reads the configuration before claiming.
- `runningSession` is gone from `status.ts`; the refusal's `<what>` still reads the live status through `readStatus`, as the spec says.
- `test/hold-claim.ts` is the helper existing tests use to hold a claim; the eslint suppressions for `watch.ts`, `merge.ts`, `plan.ts` and `answer.ts` only shrank.
- Review, with the developer's leave to fix and merge: added tests that `answer` holds one claim through the resumed session, and that a merge resumed by a run or a watch doesn't give up their claim. Tried with real processes: a watch against every other command, `stop`, a killed watch and two watches started together.
