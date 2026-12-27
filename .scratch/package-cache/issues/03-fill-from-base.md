# 03: Fill and publish a package cache from the base branch

**What to build:** Build the fill adapter in `engine/src/adapters/` on the base, fingerprint and state decisions from 02. Keep the folder rules and messages in the package cache core module. Pass the sandbox selection and a stop signal. On a matching failed fingerprint, skip the attempt and log once whether the session can use the previous fill. Exercise the adapter with npm archives before exposing it to sessions. Covers stories 2–8.

Follow `checkBaseCommit` in `adapters/base-check.ts`. Create a temporary `isengard/package-cache-<id>` branch at the selected commit. Open `openCheckSandbox` in `adapters/check-sandbox.ts` with normal `copyToWorktree`, no agent, no old package cache and no automatic project `setup`. Keep the existing sandbox home preparation through `createReadySandbox`. Run the project `setup` commands in order, stopping the fill at the first failure or timeout. Then run all `check` commands in order, continuing after a failure or timeout. Use the command runner in `adapters/run-check.ts` with the check's 20-minute per-command timeout and cancellation. Pass cancellation through to the running sandbox command so its child processes also end before cleanup. A failing check logs that the result may be incomplete and deleting the folder allows another fill. Close with `closeDiscarding` and delete the temporary branch on all exits.

For this slice pack `.npm/_cacache` only. Skip missing or symlinked download folders. Measure the retained data in the sandbox before packing, fail above 2 GB and give the measured size. Pack from the sandbox home into a randomly named folder in the worktree. Move only regular archives into the new host directory, then write `state.json` via a temporary file and rename. Publish only after every archive is in place. After success remove every other fill directory while the session's claim protects it. A failure at startup, in `setup`, at the size limit, during packing or moving, or while working with the package cache on the host leaves the previous complete fill usable where possible. Record the failure when state can be written and discard the unfinished fill. A stop during startup, commands, packing or transfer discards any unfinished fill, closes any sandbox that opened, deletes the temporary branch and records no failure. Expose the usable archives or absence and a stopped result so the caller can end the session before a ticket starts.

Log the start with the base branch and why the fill is needed, including that it can take minutes and occurs only when needed. Log a completed fill's duration, size and tools. On failure log the reason, whether a previous fill is used, that a change in package files or commands allows another attempt, and the folder to delete to try sooner. These messages are log lines. The adapter does not publish ticket activity.

Ensure Isengard's `.isengard/.gitignore` exists before creating the first fill directory, including in a project where no ticket has written a record yet. Treat replacing `state.json` as the publication point. A crash before it must leave the previous fill usable. Once the new state is published, preserve its archives even if post-publication cleanup fails.

**Blocked by:** 02

**Status:** done

- [x] One npm fill publishes usable state and archives, the next call reuses it and a base lockfile change publishes a fresh fill and removes the old one. A removed package disappears and an empty fill is reusable. Invalid or missing state and missing archives cause a fresh fill when there is no matching recorded failure.
- [x] A first fill before any ticket record leaves its files ignored by Git. An interrupted or failed state replacement leaves the old fill usable. Failure removing an obsolete directory after publication leaves the newly published fill usable.
- [x] Startup, setup failure and timeout, size, packing and moving failures preserve the previous fill and record a reason. The same fingerprint is skipped, a changed fingerprint can try again and deleting the folder allows a retry. A failing or timed-out check still reaches later commands and can publish. Failed and stopped fills clean up staging and preserve the previous fill. Stop during setup and during check leaves no temporary branch, worktree or fill directory, and no new failure record.
- [x] Exercise the adapter with a throwaway repo, an isolated sandbox test double and small `setup` and `check` scripts that write files under its private home. Use an injected short timeout or a controlled clock for timeout tests. Verify actual archive contents, state and logs without network access. Run `npm run check` in `engine/`.

## Comments

Command wiring starts in 06, after all four tools' retention rules and read-only copies are ready.

The 2 GB limit uses apparent bytes so a sparse download cannot expand past the limit when packed. A transfer across filesystems uses a cancellable copy and discards the source with the worktree.

Sandcastle's startup API has no stop signal. If a stop arrives during startup, the fill waits for startup to settle and closes any sandbox that opened before project commands run. The offline tests archive npm's real content and index files and verify that npm can read the extracted cache. A separate smoke test covered publication and cancellation in real `bwrap`.
