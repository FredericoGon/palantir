# 04: Answering resumes the ticket straight away

**What to build:** `isengard answer` resumes by default. After recording the answer (ticket 02), it checks the project's live status. If a session is running, it stops there and says the next `isengard run` will pick the ticket up. Otherwise it starts a session for that one ticket, which resumes it as in ticket 03. The session needs the usual preconditions (base branch checked out, clean tracked files). If they fail, the answer stays recorded and the command says what to fix before `isengard run` picks the ticket up. `--no-resume` records only. The `answer` record says whether a resume started. Output printed before the session starts is short and stable, because Palantír shows it (ticket 06).

**Blocked by:** 02, 03

**Status:** done

- [x] Without `--no-resume`, answering starts a session for that ticket only, which resumes it from the role that asked
- [x] With a session running in the project, the answer is recorded, nothing starts, and the command says the next `isengard run` will pick it up
- [x] When the preconditions fail, the answer is recorded and the command says what to fix
- [x] `--no-resume` records the answer and starts nothing
- [x] The `answer` record says whether a resume started
- [x] The engine README describes resuming and `--no-resume`
- [x] Tested through `answer()` with a fake agent that supports resume and a fake publisher

## Comments

- The `answer` record is written after deciding whether a resume starts, so its `resumed` is accurate. A session counts as running when `.isengard/status.json` says `running` and its pid is alive.
- `run()` gained an `only` option (a ticket id) that the resume uses to take just that ticket.
- Output before the session starts is one line: `Answered question <n> on <ticket>, committed on <branch>.`, then either `Resuming <ticket>.` or the reason nothing started.
- No real Claude Code run was available; the tests use the fake resume-capable agent. A human should check a real answer-and-resume in the end-to-end run.
