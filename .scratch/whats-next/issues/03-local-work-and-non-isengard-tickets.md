# 03: Collect uncommitted work, unpushed commits and non-Isengard tickets in GET /whats-next

**What to build:** Extend `whats-next.mjs` to collect local Git work not yet on GitHub for every included project, and local tickets and specs for projects without Isengard.

For every included Git project (read-only, under the per-command timeout, and never running `git fetch`). Run every Git command with `--no-optional-locks` (or `GIT_OPTIONAL_LOCKS=0`), because a plain `git status` rewrites the project's `.git/index`:

- **Uncommitted files:** Run `git --no-optional-locks -c core.quotePath=false status --porcelain=v1 -uall` (or `--porcelain=v1 -z -uall`). Count all modified, staged, and untracked files. When the count is greater than 0, add one item to `project.unfinished` (`id: "uncommitted"`, `kind: "uncommitted"`, no date) carrying the total `count`, the first six file names (`files: names.slice(0, 6)`), and the full file list for the expand view. Leave clean repositories without an uncommitted item.
- **Unpushed commits on the current branch:** Run `git rev-list --count HEAD --not --remotes` (handling an unborn `HEAD` with no commits as 0 rather than an error). This counts commits on the current branch that are on no remote branch, covering both a branch ahead of its upstream and a local branch with no remote branch at all, without touching other branches or running `git fetch`. When the count is greater than 0, add one item to `project.unfinished` (`id: "unpushed"`, `kind: "unpushed"`, no date) carrying the commit `count` and current branch name.
- If a Git command fails or times out on a project, add a warning to `project.warnings` without stopping other projects.

Only for projects where `isengardInstalled` is `false`:

- Resolve the tickets directory using `ticketsDirOf(projectPath)` from `server.mjs` (defaulting to `.scratch`; if `ticketsDirOf` returns `{ error }`, record it in `project.warnings` and skip ticket/spec reading for that project).
- Read every feature folder under `<ticketsDir>/<feature>/`:
  - Parse ticket files matching `<NN>-<slug>.md` under `issues/` using the repo's markdown conventions (`docs/agents/issue-tracker.md` and `engine/src/tickets.ts`): first `# ` heading as title, `Status:` field (case-insensitive), `Blocked by:` field resolving same-feature numbers (`01`) and cross-feature IDs (`feature/01`) while treating `None` as no blockers, unticked checklist items (`- [ ] ...`), and full markdown body.
  - Omit finished tickets (`done` or `wontfix`). A blocker counts as done when its parsed status is `done`.
  - Tickets with status `ready-for-human` or `needs-info` whose blockers are all done go into `project.waiting` (`id: "ticket:<feature>/<NN>"`, `kind: "ticket"`, `ref: "<feature>/<NN>"`, `status`, `steps`: array of unticked step texts, `body`: full markdown).
  - All other unfinished tickets (blocked `ready-for-human`/`needs-info`, `ready-for-agent`, `needs-triage`, etc.) go into `project.unfinished` (`id: "ticket:<feature>/<NN>"`, `kind: "ticket"`, `ref: "<feature>/<NN>"`, `status`, `blockedBy`: list of unfinished blocker IDs so the UI can show `"Blocked by ..."`, `body`: full markdown).
  - A `<ticketsDir>/<feature>/spec.md` whose feature has no ticket files in `issues/` (and whose status is not `planned`, `done`, or `wontfix`) goes into `project.unfinished` (`id: "spec:<feature>"`, `kind: "spec"`, `ref: "<feature>/spec"`, `title` from first `# ` heading or feature slug, `body`: full markdown).
- In projects where `isengardInstalled` is `true`, never include `.scratch/` tickets or specs in What's next (ADR 0032).

Preserve the group ordering in `project.waiting` and `project.unfinished`: oldest dated items first, and items without a date (including uncommitted work, unpushed commits, and local tickets/specs) last.

**Blocked by:** 02

**Status:** done
**Size:** medium (~300 lines)

- [x] A clean, fully pushed project produces no uncommitted or unpushed items; modified tracked files and untracked files produce one `uncommitted` item with the exact count and first six file names.
- [x] Commits ahead of a remote branch and commits on a local branch with no remote branch both produce one `unpushed` item with the exact commit count, using only Git 2.38-compatible read-only commands and never running `git fetch`.
- [x] In a project without Isengard, unblocked `ready-for-human` and `needs-info` tickets appear in `project.waiting` with their unticked `- [ ]` steps; blocked tickets and other unfinished tickets appear in `project.unfinished` with their unfinished blockers; `done` and `wontfix` tickets are omitted; and a spec without tickets appears in `project.unfinished`.
- [x] In a project with Isengard installed, `.scratch/` tickets and specs are excluded from What's next items.
- [x] Items without a date sort after dated GitHub items in `project.waiting` and `project.unfinished`, and a Git failure on one project records a warning without stopping other projects.
- [x] Reading a project leaves its `.git/index` unchanged, tested with a tracked file whose modification time changed but whose content did not.
- [ ] Add HTTP tests in `test/whats-next-local.test.mjs` using real temporary Git repositories (including a local bare remote for pushed/unpushed/no-remote-branch cases) and fake `gh`; verify `npm test` at root and `npm run check` in `engine/` pass.

## Comments

Check Git 2.38 compatibility (`git -c core.quotePath=false status --porcelain=v1 -uall` and `git rev-list --count HEAD --not --remotes` are both standard in Git 2.38+). Do not call `.trim()` on `git status --porcelain=v1` output before splitting lines: an unstaged modification starts with a leading space (`" M file"`), which `.trim()` strips and breaks `.slice(3)` on the first entry (split on `/\r?\n/` and filter empty lines, or use `-z`). Keep fixtures free of private names or real paths.

### Implementation notes

- `server.mjs` forwards `ticketsDirOf` in `helpers` to `readWhatsNext` in `whats-next.mjs` (which defaults to `.scratch` when `ticketsDirOf` is omitted in direct unit calls).
- Every Git command in `whats-next.mjs` runs with `--no-optional-locks` (`remote get-url origin`, `-c core.quotePath=false status --porcelain=v1 -z -uall`, `rev-list --count HEAD --not --remotes`, `branch --show-current`, and unborn-HEAD checks `symbolic-ref -q HEAD` + `rev-parse --verify --quiet HEAD`). Using `-z` avoids `.trim()` bugs on leading status spaces and handles spaces, UTF-8 names, and renames/copies (`orig -> dest`) cleanly while keeping `.git/index` unchanged.
- Local Git work items carry `createdAt: null`, so `compareCreatedAtAsc` places them after dated GitHub items: `uncommitted` includes `count`, `files` (first 6), and `allFiles` (full list for the expand view); `unpushed` includes `count` and `branch` (`null` on detached `HEAD`).
- For projects with `isengardInstalled === false`, `readLocalTicketsAndSpecs` resolves `ticketsDirOf(projectPath)`, verifies symlink/path containment inside the project root (excluding `.git` and `.isengard`), parses markdown fields (`Status:`, `Blocked by:`, `# ` title, unticked `- [ ]` steps ignoring fenced code blocks), resolves same-feature and cross-feature blockers across all features, routes unblocked `ready-for-human`/`needs-info` tickets to `project.waiting`, routes other unfinished tickets and specs without ticket files (excluding `planned`/`done`/`wontfix`) to `project.unfinished`, and omits `done`/`wontfix` tickets. Projects with `isengardInstalled === true` never read `.scratch/` tickets or specs (ADR 0032).
- `test/whats-next.test.mjs` and `test/whats-next-github.test.mjs` fixtures were updated so fake Isengard `node_modules/` directories are listed in `.git/info/exclude` and git-call assertions account for the new read-only `--no-optional-locks` local Git checks.
- `node --check` passed on all modified/added `.mjs` files, and `test/whats-next-local.test.mjs`, `test/whats-next.test.mjs`, `test/whats-next-github.test.mjs`, `test/tickets.test.mjs`, and `test/other-devices.test.mjs` all pass. The final criterion remains unticked because full `npm test` and `cd engine && npm run check` wait for Isengard's check.
