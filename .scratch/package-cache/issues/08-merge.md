# 08: Use the package cache in merger and check sandboxes

**What to build:** Extend `engine/src/merge.ts` and its check sandbox callers to ask for the package cache only on a route that will open a sandbox. Keep the claim held and the existing ordering of provider, quota, shared glossary and Docker checks, live status and Ctrl-C before the fill. In `mergeClaimed` and `runMergeRound`, check the route before the first sandbox and before changing the ticket branch or writing its record. If the base moves and a later round first needs a sandbox, do that round’s readiness checks and ask for the package cache before starting its sandbox work. Preserve any Git work the earlier round already completed. Use `Feature.into` for the package cache's base when set, regardless of the pull request's target. A route that only merges or updates with Git uses no package cache. A stopped fill ends without changing the ticket branch or writing a record. If the fill fails, log and go on with the previous fill or without one.

Thread the chosen fill with one session warning scope through the merger's `createReadySandbox` call and via `checkParamsFor` to `adapters/merge-check.ts`, `adapters/base-check.ts` and `openCheckSandbox`. The merger, Isengard's check of the updated branch before or after a merger, and the check of the base alone receive separate private copies before `setup`. The package cache fill sandbox itself continues to start fresh. Use the same entry point when `run` or `answer` resumes a merge, so a current fill or matching recorded failure is reused. Keep log-only diagnostics out of records and live status, and keep fill time out of the ticket's time. Covers stories 1–7 and 10–12 for merges.

**Blocked by:** 06

**Status:** done

- [x] A check-first merge fills once, and its check before any agent, the check of the base alone if needed, and any later merger and check use private copies ready before `setup`. A merger-first route also fills before its agent starts. A route with no sandbox opens none for the package cache.
- [x] A merge that first takes a Git-only route and later needs a sandbox because the base moved runs the new round's readiness checks before asking for the package cache. A refusal on the new route does not start a fill.
- [x] The feature-branch merge uses `Feature.into` for the package cache even though the check still evaluates the pull request's actual base. An answered merge asks through `merge`, respects a matching failed fingerprint, and does not start a separate fill in `answer`.
- [x] First Ctrl-C during the fill leaves the ticket branch as it was and writes no ticket record or failed fill. A failed fill with or without a previous one lets the merge follow its normal route. Repeated unpack failures across the merge's sandboxes produce one warning.
- [x] Cover the routes through `merge` with throwaway Git repos, fake agents and publisher and an isolated sandbox test double. Reuse the seams of `engine/test/merge-fixture.ts` and `engine/test/merge-check.test.ts`. Keep tests offline. Run `npm run check` in `engine/`.

## Comments

The merge selects a fill when its first sandbox route passes readiness. It keeps that selection and one unpack warning scope across later checks and rounds. The ticket record excludes cache preparation time, including when a Git-only round already pushed an update.

The offline merge tests passed, as did `npm run check` in `engine/` and `npm test` at the repository root.

The review kept Ctrl-C under Isengard's control while the merger sandbox opens, including during cache unpacking. The regression test sends Ctrl-C during startup and checks that the remote branch stays at its original head and the project claim is released.
