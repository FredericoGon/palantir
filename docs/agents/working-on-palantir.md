# Working on this repo

Rules for changing Palantír and Isengard themselves. They are not for projects that only use Isengard: those follow their own guidance.

## This repo is public

Nothing private may reach its files, branch names, commits, pull requests or issues:

- no names of people or of other projects, and no work details. Say "a developer", "Project A", "Project B";
- no local paths, hostnames, emails or credentials.

Real Sandcastle logs and Isengard records contain absolute paths and project names. When you copy real output into a test fixture, replace the home folder with `/home/dev` and the project names with made-up ones.

Scan the whole diff, the commit messages and the pull request text before every push. Compare them with the folder names in the developer's projects folder.

Isengard's reviewer also looks for private details before a ticket's branch is pushed, but its search doesn't replace this scan: it is not given the developer's project names, and nothing checks the commits made after it.

## Running Isengard here

- This repo runs Isengard from its own build: `npm run isengard -- run` (add `--dry-run` to preview). Never a bare `npx isengard`, which downloads an unrelated package.
- `engine/dist/` is not committed. After pulling or merging an engine change, run `npm run build` in `engine/` (or `npm install` at the root, which also installs its dependencies).
- `.isengard/config.json` sets `check` to `["cd engine && npm run check", "npm test"]`: Isengard runs both commands in the ticket's sandbox before it opens a ticket's pull request. A failing check gets one fix-up by the last role; if it still fails, Isengard opens a draft pull request and ends the ticket `check-failed`.
- On a machine without `bwrap` (macOS), choose another sandbox in `.isengard/config.local.json`. For Docker, follow [the Docker sandbox guide](docker-sandbox.md).
- For tests and trials, set `ISENGARD_HOME` to a scratch folder so that they don't write to the developer's own `~/.isengard`.

## Reviewing an agent's pull request

Passing tests are not enough: agents' pull requests have passed every test and still broken on real data, because their fixtures were made by hand.

1. Check the branch out in a separate git worktree. The developer may be running Palantír from the main checkout.
2. Run `npm test` at the root and `npm run check` and `npm run typecheck` in `engine/`. `npm run check` includes the engine test suite. Check the exit code of each command.
3. Check that every criterion in the ticket is really met.
4. Try it on real data:
   - Palantír: start it from the worktree with `PORT=4399 npm start` and look at the page. The default port, 4321, may be in use by the developer.
   - Isengard: build the branch's engine and run it on a throwaway git repo.
5. Scan the diff for private details, as above.
6. A ticket left at `ready-for-human` needs a check only a human can do, usually by eye. Once that check is done, set the ticket to `done` on its branch before merging.

Merge only when the developer asks.

Stop only the servers you started, by their process id, never with a `pkill` pattern. Don't remove a git worktree while an Isengard run is going: its sandbox uses the repo's worktree folders.

## Releasing

Follow `docs/releasing.md`. After merging an engine change, check its "When to release" table, and propose a release when a rule is met. The developer decides, and approves the version on npm. Never push an `isengard-v*` tag without their yes: it starts a release.
