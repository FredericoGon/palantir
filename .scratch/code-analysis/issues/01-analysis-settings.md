# 01: Configure analysis and refuse missing credentials before work starts

**What to build:** Add optional `analysis` to `engine/src/config.ts`. Read it from `.isengard/config.json` or `.isengard/config.local.json`, with the local value replacing the entire key. The only keys are `commands` (required non-empty list of non-empty strings, validated like `check`), `env` (optional list of valid environment variable names), and `unreachableExitCode` (optional integer from 1 to 125). Reject invalid names without echoing the entry. There is no default or analyzer discovery.

Resolve each listed name from Isengard's environment first, then from `.isengard/analysis.env` in the project folder given to the command. The file has one `NAME=value` per line and only listed names are used. Refuse a file tracked by Git or one Git does not ignore, with the line to add to `.gitignore`. Refuse any `copyToWorktree` entry that would copy the file, including an enclosing directory if it is copied. Keep values separate from the public config and diagnostics.

Wire preflight into `run` in `engine/src/session.ts`, `watch.ts`, `answer.ts`, `adapters/fix.ts`, `merge.ts` and `adapters/finish.ts`. A missing value names the variable, the environment and `.isengard/analysis.env`. Keep this check at the execution boundaries so reading config or listing tickets does not require credentials. Analysis must be configurable independently of `check` and `featureBranch`. Covers stories 1, 2, 6 and 16.

**Blocked by:** None

**Status:** done

- [x] Config validation enforces the shape, rejects unknown keys and never repeats an invalid variable entry. A local object replaces the committed object as a unit.
- [x] Git tracking, ignore and worktree copy checks reject unsafe file placement. The resolver uses the project's folder even when a watch runs from its fetched checkout.
- [x] Each listed command refuses missing values before agent work. Config and credential errors contain no values. Configs without `analysis` still load and run as before.
- [x] Extend `engine/test/project-config.test.ts` and use the existing command fixtures to exercise invalid values, local replacement, environment precedence, file-only and missing values, tracked and unignored files, and copy rules. Use fake agents to assert that missing credentials start no agent and use no network.

## Comments

Use the command's project folder for per-machine files, as with `loadFeatureConfig`. The watch's fetched checkout supplies work to run. The spec separately requires credential preflight for `finish` and lets `--skip-analysis` bypass the analysis and second fetch. Ticket 07 keeps that preflight on the skip path and preserves the order of the existing finish refusals.

Credential preflight runs before any feature-branch lookup that could contact `origin`. An empty environment value falls back to the file. The file must be a regular file, and Isengard reads everything after the first `=` as the value.

Preflight refuses a resolved value containing a null byte. Process environments cannot carry that byte, and a process launcher may include the value in its error.
