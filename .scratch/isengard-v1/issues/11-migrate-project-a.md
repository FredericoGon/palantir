# 11: Migrate Project A

**What to build:** Project A runs its tickets with Isengard instead of its own script. Needs a human: the work happens in another repository, which a palantir agent can't push to. Project A has no ticket ready for an agent today, so a small real ticket is written for the check.

**Blocked by:** 09, 10

**Status:** done

- [x] Project A has Isengard as a pinned dev dependency and a committed Isengard config (implementer only or implementer then reviewer, as the project's owner chooses)
- [x] `isengard run --dry-run` lists the same ready tickets the old script did
- [x] A small real ticket goes all the way to a pull request through Isengard
- [x] The old orchestrator script and its prompt are deleted

## Comments

**Done on 2026-12-08.** Project A installs Isengard 0.1.0 as a pinned dev dependency and commits a config running implementer then reviewer. Its old script and prompt are deleted, along with the dev dependencies only that script used.

To check the dry run, a ticket was temporarily marked ready. The old script and `isengard run --dry-run` then listed the same ticket and branch.

The real check was a small new ticket in Project A: show how many titles each group of a list screen holds. `isengard run` took it through the implementer and the reviewer to a pull request. The pull request was marked done with every criterion ticked, and its typecheck and tests passed. The reviewer committed no changes.
