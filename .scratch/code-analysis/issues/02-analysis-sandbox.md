# 02: Run analysis of one commit in a sandbox without an agent

**What to build:** Add `engine/src/adapters/analysis.ts` as the entry point shared by the ticket pipeline, fixer, merger and `finish`. Given the exact commit, real branch and branch its pull request goes to, create a temporary branch at that commit. Follow `adapters/base-check.ts`: use `openCheckSandbox` with the chosen sandbox, setup, copyToWorktree and package cache, then `closeDiscarding` and delete the temporary branch, including after failed startup or interruption. Use the project sandbox even for commands that execute code from the analyzed commit. The host is used only when the project chooses `no-sandbox`. Check artifacts are not carried over.

Extend `buildSandboxWithoutAgent` in `engine/src/agents.ts` and its path through `adapters/check-sandbox.ts` to pass the resolved values to each Sandcastle provider through its `env` option for analysis. Include `ISENGARD_BRANCH`, `ISENGARD_BASE` and `ISENGARD_COMMIT`. Preserve provider defaults and package cache behavior on both warm and cold paths. Keep analysis variables out of the ticket, agent and check sandboxes, including implicit inheritance where a provider inherits the host environment. Apply the documented host-access limitation to `no-sandbox`.

Run commands in order from the repository root, stopping at the first nonzero result or timeout. Reuse the check's 20-minute per-command limit and cancellation behavior in `adapters/run-check.ts`. Return `passed` on all zero exits, `not-analyzed` with the reason for the configured unreachable exit code, 126, 127, timeout or failed sandbox readiness, and `refused` for other nonzero exits. Cancellation must propagate so callers can stop publication.

Replace each configured value with `***` before output is kept, logged or sent. For non-passing commands, keep the last 12,000 characters of the redacted output. Apply redaction to streamed lines, captured output, setup errors and cleanup warnings. Supply safe streamed output for `finish`. Keep raw values out of the result, public summaries and error causes that can be printed. Covers story 5 and supplies the shared path for stories 3, 10–13 and 15.

**Blocked by:** 01

**Status:** done

- [x] The sandbox sees only the requested committed work, with the correct branch, base and full commit values. Setup, safe copied files and the package cache are available. The analysis worktree and branch are removed after success, refusal, failed startup and interruption.
- [x] All configured providers receive analysis variables through `env` only for analysis. Existing ticket and check sandbox calls retain their behavior.
- [x] Exit classification, first-failure stopping, cancellation, redaction and the output limit are observable through the adapter's result and output interfaces. Cover a dummy value that crosses the retained tail's cutoff so truncation cannot preserve part of it.
- [x] Use a throwaway Git repo and a local script that writes outside it to report the variables and commit it saw and exits with a test-selected code. Exercise pass, refusal, configured unreachable, 126, 127, timeout, failing setup, interruption and removal of uncommitted changes. Use fake providers to cover environment wiring and a script that prints a dummy value to exercise both streamed and retained redaction. Tests require no analyzer or network.

## Comments

`adapters/ready-sandbox.ts` currently prints some startup cleanup diagnostics directly. Route analysis diagnostics through its redacting sink, including package cache fallback, and check cancellation during sandbox startup as well as command execution.

Analysis rejects copied paths that overlap tracked files or Git metadata so they cannot replace the requested commit's contents. POSIX commands combine stderr with stdout for redaction before tail truncation. Ordinary `no-sandbox` commands get blank values for the Analysis inputs. Host processes still run with the developer's access.
