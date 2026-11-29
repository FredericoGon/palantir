# 02: Dry run lists ready tickets

**What to build:** In any project with a minimal Isengard config, `isengard run --dry-run` lists the ready tickets in `.scratch/`, each with the ticket branch it would get, and changes nothing. A ticket is ready when its status is `ready-for-agent`, every ticket it is blocked by is a done ticket on the base branch, and it is not awaiting review (no ticket branch exists locally or on the remote). This is the first slice of the Isengard package: the package itself, its CLI, the minimal config (with defaults) and the local-markdown ticket source, plus the test harness every later ticket uses: a temporary git repo with real tickets and config, driven through the top-level run entry point.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] The Isengard package exists in its own folder of the repo, in TypeScript, with Vitest, and Palantír's UI still has no dependencies
- [ ] `isengard run --dry-run` prints the ready tickets in stable order (feature, then ticket number) with their branches, and changes nothing in the repo
- [ ] Both ticket formats are understood for `Status:` and `Blocked by:` (`**Status:** x`, `Status: x`, `**Status**: x`)
- [ ] `Blocked by: None (can start immediately)` and lists such as `01, 03` are both understood
- [ ] A ticket blocked by a ticket that isn't done on the base branch is not listed
- [ ] A ticket whose blocker can't be found is not listed, and a warning names the missing blocker
- [ ] A ticket whose branch already exists locally or on the remote is not listed, with a message saying it is awaiting review
- [ ] Branch names default to `sandcastle/<feature>/<NN>-<slug>` and the base branch to `main`
- [ ] Tests cover each rule above through the top-level run entry point against a temporary git repo
