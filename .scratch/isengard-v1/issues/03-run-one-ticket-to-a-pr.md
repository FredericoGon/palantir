# 03: Run one ticket to a pull request

**What to build:** `isengard run` takes the first ready ticket, runs the implementer role on it in a Sandcastle sandbox on its own ticket branch cut from the base branch, reads the ticket's final status from that branch, and, when it is `done`, pushes the branch and opens a pull request against the base branch. Isengard refuses to start unless it is on the base branch with no uncommitted changes to tracked files. The implementer role is Isengard's own, written generically: test-first, ticks the acceptance criteria, sets the status, commits code and ticket together, reads the project's own guidance and finds the project's check and test commands from the project rather than assuming npm. It is the only source of the implementer's instructions. The test harness gains a fake agent provider, Sandcastle's no-sandbox provider, a local bare repo as the remote, and a fake publisher that records requested pull requests.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] A ready ticket whose agent marks it `done` and commits ends with the branch pushed and one pull request requested, titled with the feature and ticket title, its body pointing to the ticket file
- [ ] The outcome is read from the committed ticket file on the branch, not from anything the agent says
- [ ] `isengard run` exits non-zero with a clear message when not on the base branch, or when tracked files have uncommitted changes
- [ ] The implementer role's instructions contain nothing project-specific (no npm commands, no commit prefixes, no project paths) and tell the agent to read the project's guidance files and find its check commands
- [ ] The implementer receives the ticket, its feature's spec and the ticket and base branch names
- [ ] Sandcastle runs are named after the role with the ticket appended, so Palantír shows the right character
- [ ] The publisher is behind an interface, with one implementation using git and the `gh` CLI
- [ ] Tests cover the happy path and the preflight refusals through the top-level run entry point with the fakes
