# 10: Trial the report and the private-detail Question, then release

**What to build:** a trial in a throwaway project that checks what a fake agent can't (whether the reviewer reports honestly, and whether "Remove it" really clears the history), then a minor release of Isengard. See the spec's "Release and Upgrades" and "Testing Decisions" (by eye). Needs a human: it needs real agent runs, a look at GitHub and Palantír, and npm's two-factor step.

In the spec's order:

1. Trial before the release, in a throwaway project, with this repository's engine build and `ISENGARD_HOME` set to a scratch folder:
   - a ticket that can be fully checked;
   - a ticket with a criterion the sandbox can't check (such as one that needs a browser);
   - a ticket with a made-up name and key planted in an early commit, answered "Remove it".

   For the first two, compare each line of the report with what the reviewer's activity shows it did.
2. Release as the next minor version, following `docs/releasing.md`, on its own or with whatever else is ready then. The release notes say that a ticket can now stop on a Question about a private detail, also under the watch, and that projects and Palantír can be upgraded in any order.

**Blocked by:** 01, 02, 03, 04, 05, 06, 07, 08, 09

**Status:** ready-for-human

- [ ] The fully checked ticket's pull request starts with "Ready for you", and each requirement line matches what the reviewer's activity shows
- [ ] The ticket with an unchecked criterion starts with "Look at this first", and its unchecked line gives the reason
- [ ] The planted name and key led to a Question that named where they were without repeating them; after "Remove it" no pushed commit or message holds them, and the pull request opened
- [ ] The descriptions look right on GitHub, with no live mention, link or issue reference from the report
- [ ] Palantír shows the label on each ticket, with the reason for "look first"
- [ ] The release follows `docs/releasing.md` (published, tagged, installs in a fresh project), and its notes mention the new Question

## Comments

- The spec puts the trial before the release, and this ticket keeps that order.
- The trial's tests are the real runs themselves; this ticket adds no automated test.
