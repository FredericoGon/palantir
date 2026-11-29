# 12: Migrate Project B

**What to build:** Project B runs its tickets with Isengard instead of its own script and Python ticket helper. Its coding standards move into its own project docs, where the reviewer role finds them. Needs a human: the work happens in another repository. Project B has no tickets today, so a small real ticket is written for the check.

**Blocked by:** 09, 10

**Status:** ready-for-human

- [ ] Project B has Isengard as a pinned dev dependency and a committed Isengard config with implementer then reviewer
- [ ] Its coding standards live in its project docs and its `CLAUDE.md` or `AGENTS.md` points to them
- [ ] `isengard run --dry-run` lists the same ready tickets the old script did
- [ ] A small real ticket goes all the way to a pull request through Isengard, and the reviewer's pass applies the coding standards
- [ ] The old orchestrator script, its prompts and the Python ticket helper are deleted
