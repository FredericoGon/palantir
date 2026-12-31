# Agents read a glossary kept in another repo in place, and only suggest changes to it

Some projects share one glossary, kept in a repo of its own, and hold only a pointer to it. An agent's sandbox shows it nothing but its own project, so the pointer leads nowhere and the agent works without the shared terms, without anyone noticing. A project can now set `glossary` in its Isengard config to the path of that file, relative to the project's folder, such as `../reference-repo/glossary.md`. A project that doesn't set it works exactly as before.

**The agent sees the real file, read-only.** Isengard mounts that one file into the sandbox, and nothing else from the other repo. There is no copy to refresh or clean up.

**The agent sees the file as it is on disk,** committed or not, because discovery sessions change the glossary often and the next run should know the latest terms. A half-finished edit is visible too.

**Isengard tells the agent where the glossary is,** in every role's prompt: planner, implementer, reviewer, fixer and merger. The file's name, and the way the project's own documents point to it, don't matter.

**The project's own `CONTEXT.md` wins** where the two disagree, because it is more specific. The agent reports the disagreement.

**An agent never changes the shared glossary; it suggests.** A suggestion is a kind of retro finding of its own, and always goes to the lesson inbox. The lesson review lists suggestions separately, and the developer applies the ones they accept. An agent asks a Question only when the glossary contradicts the ticket and a wrong guess would be costly.

**A missing file stops Isengard before any agent starts,** with a message that names the path. Going on without the glossary is the problem this decision solves.

**The path is in the committed config,** so that no machine can forget it. A machine that keeps its repos elsewhere overrides it in `config.local.json`. Isengard never puts the path in a pull request.

## Considered options

- **Share any list of folders**: rejected because only the glossary is needed. More to read costs tokens, and a whole repo could expose files that agents should not see.
- **A copy in each project, brought in with `copyToWorktree`**: rejected because the copies drift apart, and a missing one is skipped without a word.
- **A temporary copy for each run**: rejected because a crash can leave it behind, an agent can commit it, and a read-only mount gives the same result without either.
- **Paste the glossary into the prompt**: rejected because every role would pay for all of it, whatever its size.
- **Teach roles more glossary names, such as `glossary.md`, and to follow a map**: rejected because Isengard now names the file, and because a relative path in a map doesn't work from a ticket's worktree.
- **Report suggestions as project lessons**: rejected because once a retro commits, Isengard takes its project lessons to be in the pull request and keeps them out of the lesson inbox. A suggestion for another repo can't be in that pull request, so it would be lost.
- **Let agents, or the lesson review, edit the glossary**: rejected because it belongs to several projects, and a change to it needs the developer's decision.

## Consequences

With the `no-sandbox` option nothing enforces read-only: the agent is only told not to edit the file. Mounting a single file was never tried with Docker on macOS, and no trial is planned: the Mac runs with `no-sandbox`.
