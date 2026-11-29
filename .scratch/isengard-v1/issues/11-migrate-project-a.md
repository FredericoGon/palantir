# 11: Migrate Project A

**What to build:** Project A runs its tickets with Isengard instead of its own script. Needs a human: the work happens in another repository, which a palantir agent can't push to. Project A has no ticket ready for an agent today, so a small real ticket is written for the check.

**Blocked by:** 09, 10

**Status:** ready-for-human

- [ ] Project A has Isengard as a pinned dev dependency and a committed Isengard config (implementer only or implementer then reviewer, as the project's owner chooses)
- [ ] `isengard run --dry-run` lists the same ready tickets the old script did
- [ ] A small real ticket goes all the way to a pull request through Isengard
- [ ] The old orchestrator script and its prompt are deleted
