# 08: Explain how projects configure and use analysis

**What to build:** In `engine/README.md` add “Analysis” immediately after “Check”. Update “Config”, “Merge”, “Fix”, “Finish” and “One pull request per feature” where behavior changes. Update the old wording that `finish` takes no arguments. Document `analysis.commands`, `analysis.env` and `analysis.unreachableExitCode`, their validation and the whole-key local override in `.isengard/config.local.json`. Show a generic command and variable name. Explain the three supplied `ISENGARD_*` variables, repo-root execution, first failure and the 20-minute limit per command. Explain that analysis commands produce their own coverage output, put findings at the end of their output because only the last 12,000 characters are kept, and use the configured exit code to signal an unreachable analyzer. Without that setting, an analyzer outage returned with an ordinary nonzero exit counts as refusal.

Document preflight for `run`, `watch`, `answer`, `fix`, `merge` and `finish`, environment precedence over the ignored project-root `.isengard/analysis.env` file, the `NAME=value` format and the Git and `copyToWorktree` requirements. Explain that the snapshot runs in a separate sandbox without an agent, that Isengard redacts values, and that agent-written code under analysis still runs with the token present. Use a token scoped to submitting analysis and reading its result. With `no-sandbox` agents run with the developer's rights and can read the file or an exported variable. Never put a token in command text or `.sandcastle/.env`, which Sandcastle passes to agents. Have projects record coverage targets in their own instructions.

Describe the two analysis fix-ups, the draft and `check-failed` route, and the local findings and public disposition. Explain the merger's refusal and Git-only paths, and how `finish` analyzes origin and can refuse, warn or skip with `--skip-analysis`. Point out that projects with no analysis retain their current workflow. Projects that opt in must upgrade Isengard on every machine before setting the key because older versions reject it. This ships in the next minor release. The vocabulary and ADR changes are already present.

**Blocked by:** 05, 06, 07

**Status:** ready-for-agent

- [ ] The section and all five named cross-references describe the shipped behavior, including the skip option, upgrade order and failure outcomes.
- [ ] The examples contain only placeholders and explain credential placement, scope, redaction and the limits of `no-sandbox`.
- [ ] Read the instructions against the CLI usage and the ticket, fix, merge and finish tests. Run Prettier in write mode on `engine/README.md` and run the engine's `npm run check`.
