# 07: The "One pull request per feature" guide

**What to build:** a section of that name in `engine/README.md`, so a developer can work this way without asking anyone. The content is listed under "Documentation" in `.scratch/feature-branches/spec.md`. The setting and commands are documented already; link to them and don't repeat them.

- **The steps** from start to end, with the commands, including `--no-track` and the first push.
- **Several features at once,** with one Git worktree each: the command, the ignored files a new worktree lacks, the run history that goes with the folder, and the shared quota.
- **Bringing in the base branch:** merge, never rebase, preferably while no ticket pull request is open.
- **Changes asked for in the final review:** small ones as commits on the feature branch, larger ones as new tickets, then `isengard finish` again.
- **Merging and cherry-picking:** squash or merge commit, not "Rebase and merge"; both cherry-pick commands; deleting the branch and the worktree.
- **Holding a feature back, dropping it, or shipping part of it.**
- **Starting to use it** in an existing project: finish the features in progress first, commit the setting to the base branch before cutting a feature branch, and remove a `baseBranch` override from `config.local.json`.

Covers story 15.

**Blocked by:** 03, 06

**Status:** ready-for-agent
**Size:** small

- [ ] The section covers every point above, in simple words
- [ ] Every Git and Isengard command in it was run in a throwaway repo and works as described
- [ ] Examples use made-up names only, such as `shop` and `csv-export`
- [ ] `README.md` links to the section
- [ ] `npm run check` in `engine/` passes, Prettier on `engine/README.md` included
