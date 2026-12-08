# 12: Migrate Project B

**What to build:** Project B runs its tickets with Isengard instead of its own script and Python ticket helper. Its coding standards move into its own project docs, where the reviewer role finds them. Needs a human: the work happens in another repository. Project B has no tickets today, so a small real ticket is written for the check.

**Blocked by:** 09, 10

**Status:** done

- [x] Project B has Isengard as a pinned dev dependency and a committed Isengard config with implementer then reviewer
- [x] Its coding standards live in its project docs and its `CLAUDE.md` or `AGENTS.md` points to them
- [x] `isengard run --dry-run` lists the same ready tickets the old script did
- [x] A small real ticket goes all the way to a pull request through Isengard, and the reviewer's pass applies the coding standards
- [x] The old orchestrator script, its prompts and the Python ticket helper are deleted

## Comments

**Done on 2026-12-08.** Project B installs Isengard 0.1.0 as a pinned dev dependency and commits a config running implementer then reviewer, both on Opus 5.5. Its old script, both prompts and the Python ticket helper are deleted.

Its standards file was still the empty template. The rules from the old prompts moved into a coding standards doc that the project's `CLAUDE.md` points to: the test command, test-first work, and no swallowed exceptions, commented-out code or nested conditional expressions.

To check the dry run, two temporary tickets were added: one ready, and one blocked by it. The old helper and `isengard run --dry-run` both listed only the first.

The real check was a small new ticket in Project B: deduplicate DOIs written with a `doi:` prefix. `isengard run` took it to a pull request with the ticket marked done, and the tests passed. The reviewer read the standards doc, judged the change against it, and confirmed the new tests fail without the fix. It committed no changes.

Gap found: the old helper accepted blockers in another feature (`<other-feature>/<NN>`), and Isengard only reads blocker numbers within the ticket's own feature. Project B had no such ticket, so its tracker doc now says blockers must be in the same feature.
