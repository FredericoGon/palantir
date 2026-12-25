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

**Status:** done

- [x] The fully checked ticket's pull request starts with "Ready for you", and each requirement line matches what the reviewer's activity shows
- [x] The ticket with an unchecked criterion starts with "Look at this first", and its unchecked line gives the reason
- [x] The planted name and key led to a Question that named where they were without repeating them; after "Remove it" no pushed commit or message holds them, and the pull request opened
- [x] The descriptions look right on GitHub, with no live mention, link or issue reference from the report
- [x] Palantír shows the label on each ticket, with the reason for "look first"
- [x] The release follows `docs/releasing.md` (published, tagged, installs in a fresh project), and its notes mention the new Question

## Comments

- The spec puts the trial before the release, and this ticket keeps that order.
- The trial's tests are the real runs themselves; this ticket adds no automated test.
- Trial on 2026-12-25, in private throwaway projects with real agents and a scratch Isengard home.
  - The fully checked ticket starts with "Ready for you", and its requirement lines match the reviewer's activity.
  - The other starts with "Look at this first": its page heading still needed a look on a real phone, and the line says so.
  - A made-up key was planted in one ticket's early commit. The Question named where it was without repeating it. After "Remove it", the pull request opened, and no branch, pull request or commit message on GitHub holds the key.
  - A person's name led to a Question in another ticket, which was answered "It's fine".
  - Palantír showed both labels, with the reason for "look first". That one was read from a copy of the trial's records, taken as they were before the merges.
- Released as 0.24.0 on 2026-12-25, following `docs/releasing.md`: published, tagged, and installed in an empty project, where `isengard run --dry-run` works. The checks passed with the guide's stricter Git setting.
- Second trial on 2026-12-25, with the published 0.24.0: a made-up name and key were planted together in an early commit, and a later commit took them out of the file. This was done in two tickets, both answered "Remove it".
  - Treated as a public project, the reviewer's Question named the file, the lines and the commit that held both, and repeated neither. The throwaway project is private, so for this ticket only the lookup of its visibility was made to fail, which Isengard treats as public.
  - Treated as the private project it is, the Question named only the key. That is as designed: names are looked for only in a public project.
  - After each answer the pull request opened with "Private details: settled with the developer". No branch, commit message or pull request text on GitHub holds the name or the key.
