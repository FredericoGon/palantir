# 02: Don't run the engine tests twice when reviewing a pull request

**What to build:** In `docs/agents/working-on-palantir.md`, step 2 of "Reviewing an agent's pull request" asks for `npm run check`, `npm run typecheck` and `npm test` in `engine/`. `npm run check` already runs the whole engine test suite, so the separate `npm test` repeats it on the same code. It adds about 2.5 to 3 minutes to every review.

Change step 2 to ask for `npm test` at the root, and `npm run check` and `npm run typecheck` in `engine/`. Say in a few words that `npm run check` includes the engine's tests, so nobody adds the second run back.

Keep the root `npm test`: it runs Palantír's own tests, which the engine's check doesn't. Keep `npm run typecheck`: it uses `engine/tsconfig.json`, while the check uses the stricter `engine/.numenor/tsconfig.json`. Keep the advice to look at the exit codes.

Only this document changes. The check itself, `engine/package.json` and `.isengard/config.json` stay as they are.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Size:** small

- [ ] Step 2 no longer asks for `npm test` in `engine/`, and says why it isn't needed
- [ ] Step 2 still asks for the root `npm test`, and for `npm run check` and `npm run typecheck` in `engine/`
- [ ] The output of `npm run check` in `engine/` lists `npm test` among its steps
- [ ] No other document in the repo asks for both `npm run check` and `npm test` in `engine/`
