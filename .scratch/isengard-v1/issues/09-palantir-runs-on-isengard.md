# 09: Palantir runs on Isengard

**What to build:** palantir is the first project on Isengard. It gets its own Isengard config and runs its tickets with `isengard run`, and the temporary orchestrator from ticket 01 is deleted.

**Blocked by:** 04, 05, 07, 08

**Status:** ready-for-agent

- [ ] palantir has a committed Isengard config, using the local package
- [ ] `isengard run --dry-run` in palantir lists the same ready tickets the temporary script did
- [ ] The temporary orchestrator script and its prompt are deleted
- [ ] Run records appear in palantir's `.isengard/` folder and nothing from it shows in `git status`
