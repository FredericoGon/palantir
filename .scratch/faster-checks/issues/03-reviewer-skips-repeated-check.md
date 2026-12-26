# 03: The reviewer doesn't repeat the check on code it didn't change

**What to build:** When a project configures `check`, a ticket's reviewer runs the full check commands only if it changed something. If it changed nothing except the ticket's own file, it skips them, because Isengard runs the same commands right after it, on the same code (ADR 0016).

Today two places tell the reviewer to run everything every time: `checkLine` in `engine/src/roles.ts` ("Run them yourself and make them pass before you finish"), and `engine/roles/reviewer.md` ("Run the project's checks and tests and fix any failures before you commit"). In 43 recorded tickets with Claude Code in both roles, 34 of the reviewer's 40 full checks ran on code that hadn't changed since the last check.

The rule for the reviewer, when `check` is set:

- **It changed any file other than the ticket's own file:** run every check command after the last change and make them pass, as today. Documentation counts as a change, since a project's tests may read it.
- **It changed nothing, or only the ticket's own file:** don't run the full check commands. Isengard's check follows, and a failure comes back to the reviewer as the check fix-up.
- **Either way:** the rest of the review stays the same. It still reads the whole diff, runs the tests that cover the change, and tries the changed behaviour once against real data where it can. The time saved is not a reason to review less.

Give the reviewer its own closing line in `checkLine`, and make the sentence in `reviewer.md` defer to the Context when it gives a rule about the check. `reviewer.md` ships to every project, so without `check` the reviewer must still run the project's checks and tests every time.

These stay as they are: the implementer's instructions, the check fix-up prompt, the review of a plan, the fixer, the merger, and Isengard's own check, which still always runs before a normal pull request.

The review report must stay truthful: a reviewer that skipped the full check doesn't say it ran it.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] With `check` set, the reviewer's prompt lists the commands and states the rule above, including that Isengard runs them next
- [x] With `check` set, the implementer's prompt is unchanged
- [x] Without `check`, the reviewer's prompt still tells it to run the project's checks and tests before it commits, and mentions no exception
- [x] The reviewer's prompt has no two instructions that contradict each other about the check
- [x] The prompt says that skipping the full check doesn't replace running the related tests or trying the changed behaviour
- [x] Tests in `engine/test/role-files.test.ts` cover the reviewer and the implementer, each with and without `check`
- [x] ADR 0016 has a short note on the reviewer's exception and why it is safe, and `engine/README.md` describes it where it explains `check`

## Comments

The reviewer's report already tells it to claim only checks it ran. The prompt test now verifies that this instruction still appears alongside the configured check rule.

The Context names the last role as the recipient of a check fix-up. This is the reviewer in the default pipeline, and a project can configure a different role order.
