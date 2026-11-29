# 06: Implementer-then-reviewer pipeline

**What to build:** A ticket goes through a pipeline of roles: by default the implementer, then the reviewer, one after another in the same sandbox, each role running only if the role before it committed. Isengard ships the reviewer role, written generically: it reviews the branch's changes against the ticket, the spec and the project's own standards, and commits refinements. Every role in the pipeline writes its own run record. Also included: an opt-in end-to-end test that runs a real Claude Code agent in a real bwrap sandbox on a tiny throwaway repo, skipped unless explicitly enabled.

**Blocked by:** 03, 05

**Status:** ready-for-agent

- [ ] The default pipeline is implementer then reviewer, and both run in the same sandbox on the ticket branch
- [ ] The reviewer doesn't run when the implementer committed nothing
- [ ] The reviewer's instructions contain nothing project-specific and tell it to read the project's guidance and any coding standards they point to
- [ ] Each role's run writes its own run record
- [ ] The ticket's outcome is decided after the whole pipeline, from the branch
- [ ] The end-to-end test is skipped by default and, when enabled with credentials, takes a real ticket on a throwaway repo through both roles
- [ ] Tests cover the pipeline rules through the top-level run entry point with the fake agent
