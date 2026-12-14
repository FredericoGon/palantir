# 02: `plan`, `merge`, `watch` and `answer` claim the project too

**What to build:** every command that starts a session or a watch uses the claim from ticket 01, so no two of them can overlap in one project. A watch holds one claim from start to stop. Whether a project is busy comes from the claim everywhere in Isengard, and the old check of the live status is gone. See the spec's "Who claims", "What the developer sees" and "What changes around it".

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] `isengard plan`, `merge` and `watch` claim when the spec says, and refuse with its messages while the project is held, ahead of their other refusals
- [ ] `isengard run`, `plan`, `merge` and a second `watch` are refused while a watch is alive, between its checks included
- [ ] A watch's sessions, and a merge resumed by a run or a watch, work under the claim already held and don't give it up
- [ ] `isengard answer` on a ticket records the answer and starts nothing while the project is held, with today's two lines; otherwise it holds the claim from before the commit until the resumed session ends
- [ ] `isengard answer` on a spec is refused while the project is held, writing nothing
- [ ] `isengard answer --no-resume` records the answer in both cases and never claims
- [ ] The claim is gone after each command ends, whether it finished, refused, failed or was interrupted
- [ ] A watch that was killed blocks nothing: the next command takes over with the line in the spec
- [ ] `isengard stop` and `isengard tickets` find a session or a watch from the claim, and nothing in the engine decides that a project is busy from the live status
- [ ] `isengard tickets`, `quota` and `retry` work while the project is held
- [ ] The live status format and Palantír are unchanged, and `npm test` passes at the root
- [ ] Existing tests that faked a running session through the live status hold a claim instead
- [ ] The engine README's passages on answering, watching, planning, merging and stopping match, and none says a running session is found in `status.json`
- [ ] `npm run check`, `npm run typecheck` and `npm test` pass in `engine/`
