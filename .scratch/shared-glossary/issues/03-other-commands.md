# 03: The other commands use the shared glossary

**What to build:** what ticket 01 does for `run` also holds for `plan`, `merge`, `fix`, `answer` and `watch`. See parts 1 to 4 of `.scratch/shared-glossary/spec.md`.

- **Sandbox and prompt:** the planner, the merger and the fixer get the read-only mount and the prompt lines, and so does a run that continues after an answer.
- **A missing file,** checked where each command checks Docker today, and before that check:
  - `plan`, `merge` and `fix` stop, with no failed ticket and no run record;
  - `answer` records the answer, then says why nothing started;
  - `watch` keeps running, starts nothing, prints the message and tries again at its next check. The tickets don't count as attempted.
- **Watch:** a relative path starts at the project folder, not at the watch's own checkout in `.isengard/base/`.
- **Docs:** `engine/README.md`, where it describes these commands.

Covers stories 1, 3, 4, 5 and 8 for the other commands.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] The planner's, the merger's and the fixer's prompts hold the lines, and so does the prompt after an answer; without the setting, all are unchanged
- [ ] The merger's and the fixer's sandboxes get the mount
- [ ] With the file missing, `plan`, `merge` and `fix` stop before any agent starts and write no run record
- [ ] With the file missing, `answer` keeps the answer and says why nothing started
- [ ] A watch starts the ticket at the next check once the file is there, and a relative path leads to the same file as for `run`
- [ ] A merge that needs no agent works without the file
- [ ] `engine/README.md` is updated; the tests and `npm run check` in `engine/` pass
