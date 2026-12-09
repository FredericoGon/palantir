# 02: `isengard answer` records an answer on the ticket branch

**What to build:** A new command, `isengard answer <ticket> <text>`, with the text also accepted from `--file <path>` or standard input. In this ticket it only records the answer, as `--no-resume` will do once ticket 04 adds resuming. `<ticket>` takes the ticket ids the records use. The command fails with a clear message if the ticket has no branch or no open Question. Otherwise it creates a temporary git worktree outside the project folder, adds `**Answer** (<date>):` and the text under the open Question in the ticket file, sets the status line to `ready-for-agent`, commits `Answer question <n> on <ticket>` on the ticket branch, and removes the worktree. The developer's checkout is never touched, whatever branch is checked out and whatever changes it has. It appends a version 4 `answer` record: ticket, question number, text, when, and whether a resume started (always false here). A Question is open when there is an `asked` ticket record with no later `answer` record for the same ticket and number.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] `isengard answer` takes the text as an argument, from `--file` or from standard input, and accepts `--no-resume`
- [ ] The answer is committed under the open Question on the ticket branch, with the status set to `ready-for-agent`
- [ ] The checkout's branch, working tree and index are unchanged afterwards, even with uncommitted changes on another branch
- [ ] The temporary worktree is removed, even when the command fails
- [ ] An `answer` record is appended, and that Question no longer counts as open
- [ ] A ticket with no branch, or with no open Question, is refused with a clear message and nothing is written
- [ ] The engine README describes `isengard answer`
- [ ] Tested through the new `answer()` entry point, with the asked ticket produced by `run()` and a fake agent, not a hand-made ticket file
