# 01: An agent that needs a human asks a Question, recorded in version 4 records

**What to build:** The "if you are blocked" paragraph in the roles module is replaced by one shared Question text that every role gets (spec, "The role instructions"): when to ask and when to decide and note it in `## Comments`; set the status to `needs-info`; add a `### Question <n>` entry under `## Questions` with **What**, **Why** and **Options** (recommendation marked, parts numbered); commit and stop. After each run, Isengard reads the ticket's status on the branch. `needs-info` with an unanswered Question makes the run's outcome `asked`. The retro is skipped with its reason, the following roles don't run, the sandbox closes, nothing is pushed and no pull request opens, and the branch is kept even when the Question is its only commit. Records move to schema version 4: run records gain `asked`, an optional `question` number, and `start` (always `new` in this ticket). Ticket records gain the `asked` outcome with the Question's number, text and the role that asked. The session summary replaces "Draft pull requests opened" with "Questions asked". `isengard run` skips a ticket whose branch has `needs-info`, with the reason "waiting for an answer". The draft pull request path is removed.

**Blocked by:** none

**Status:** ready-for-agent

- [ ] Every role gets the shared Question text, and the old `ready-for-human` instruction is gone
- [ ] A run that leaves the ticket `needs-info` with an unanswered Question ends `asked`, with the retro skipped and its reason recorded
- [ ] After an `asked` run, no later role runs, nothing is pushed, no pull request opens, and the branch is kept
- [ ] Run and ticket records are version 4, and carry `asked`, the Question's number, its text, the asking role and `start: new`; versions 1 to 3 stay valid to read
- [ ] The session summary lists "Questions asked" with each ticket and the first line of its Question
- [ ] `isengard run` skips a ticket whose branch is `needs-info`, saying "waiting for an answer"
- [ ] The engine README describes Questions, the `asked` outcome and the version 4 records
- [ ] Tested through the top-level `run()`, with a fake agent whose stream lines are copied from real Claude Code output
