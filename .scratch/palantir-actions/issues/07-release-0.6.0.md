# 07: Release Isengard 0.6.0

**What to build:** Isengard 0.6.0 is published to npm with `isengard tickets`, `isengard run <ticket>`, `isengard stop` and the new Ctrl-C behaviour. Palantír runs on it. Before publishing, it is checked once end to end (spec, "Testing Decisions"): real Claude Code on a throwaway repo with a local bare remote and a stub `gh`, driven from Palantír. Needs a human: publishing asks for the maintainer's two-factor approval.

**Blocked by:** 05, 06

**Status:** done

- [x] End to end from Palantír: Run a single ready ticket, Stop it now and see it fail, Retry it, Run ready tickets, Start a watch and Stop it after the current ticket; the tickets list shows each change, and the ideas load
- [x] The engine README describes the new commands
- [x] The version is 0.6.0 and the release follows `docs/releasing.md`
- [x] It's published and installs in a fresh project
- [x] The release is tagged `isengard-v0.6.0`

## Comments

**Done on 2026-12-10.** Published `@fredericogon/isengard@0.6.0` from `main` and tagged it `isengard-v0.6.0`.

- **End to end, before publishing**, driven from Palantír (`PORT=4399`) with the engine built from `main`: real Claude Code on a throwaway project with a local bare remote, a stub `gh` for `pr create`, the pipeline `["implementer"]` and a watch every minute with a cap of 4, next to this repo for the ideas.
  - Run on e2e/02, then Stop now as soon as its agent started: it failed at once. This first left the ticket stuck as awaiting review (its worktree kept the branch), which Retry could not undo; fixed in #60 before the release. With the fix, nothing was left behind and the ticket was ready again.
  - Start watch (confirmed with the interval and cap): the watch skipped e2e/02 as needing a human, Palantír showed Retry on it, and Retry recorded a retry. Stop after this ticket let the watch finish e2e/01 and its pull request, then end.
  - Run ready tickets (confirmed with e2e/02, 03 and 04 listed) took all three, the retried 02 included, to pull requests.
  - The tickets list showed each change (01 to 04 awaiting review, 05 blocked by 01), and this repo's 13 ideas loaded.
- 0.6.0 installs with `npm install --save-exact @fredericogon/isengard@0.6.0` in a fresh project; `run --dry-run`, `tickets`, `stop` and `run <ticket> --dry-run` work there.
