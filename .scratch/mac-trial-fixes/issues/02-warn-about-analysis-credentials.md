# 02: Warn when an analysis credential comes from an unexpected place

**What to build:** in the first trial with a real analyzer, a token already set in the developer's shell silently won over the one in `.isengard/analysis.env`. Every upload was refused, and finding out why took hours. The order stays as it is and is documented; Isengard should say when it matters.

- **When to warn:** for a name listed in `analysis.env`, the environment has a non-empty value, and `.isengard/analysis.env` has a line for that name whose value is different or empty.
- **The warning** names the variable, says that the environment's value is used and the file's is ignored, and gives the way out: `env -u <NAME> isengard ...`, or removing the line from the file. It never prints a value, part of one or its length.
- **Once per command:** `resolveAnalysisEnv` in `engine/src/adapters/analysis-env.ts` runs in the preflight and again before each analysis (`engine/src/adapters/analysis.ts`). Warn only in the preflight. `isengard watch` warns when it starts, not for every ticket.
- **No warning** when only one place has the name, when both values are the same, or when `analysis` is not set.
- **Unchanged:** which value is used, and the refusal when neither place has one.

Also add to the Analysis section of `engine/README.md`:

- the warning;
- a scanner that reads Git history (Sonar's blame step) can fail in the analysis worktree with a missing Git object; for Sonar, `-Dsonar.scm.disabled=true` avoids it;
- an authorization error from the analyzer exits like a failed quality gate, so it counts as `refused` and is sent to an agent that can't fix it. A small script around the scanner can recognise that error and exit with `unreachableExitCode`, which makes it `not-analyzed`. Show a short example.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Tests cover a different value and an empty value in the file: one warning, naming the variable, with neither value in the output. They fail on the old code
- [ ] Tests cover every case under "No warning"
- [ ] A test shows that one command which runs analysis twice warns once
- [ ] `engine/README.md` has the three additions
- [ ] The project's checks pass
