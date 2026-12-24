# 07: The reviewer looks for private details and asks before anything is pushed

**What to build:** the reviewer searches everything the branch would publish for private details, asks one Question when it finds any, and on "Remove it" rebuilds the branch so that no commit or message holds the detail. See the spec's "The reviewer's instructions" and "Private details", ADR 0025 and ADR 0007, and the term **Private detail** in `CONTEXT.md`.

**The reviewer's instructions (`engine/roles/reviewer.md`):**

- A step, before "Done when", to look for private details of the kinds the Context names (ticket 06). It covers the diff (`git diff <base>...HEAD`), the messages of the branch's commits (`git log <base>..HEAD`) and the ticket file. Values that are plainly made up, such as those in a test fixture, are not findings.
- The reviewer finishes and commits its other refinements first, then asks one Question for everything it found. The Question is an ordinary one (status `needs-info`, a `### Question <n>` entry, the shared Question text): it names the file and line, or the commit, of each finding but never repeats the detail. Its options are "It's fine" and "Remove it".
- After "It's fine" the reviewer carries on and writes its report with `privateDetails: "settled"`.
- After "Remove it", the reviewer takes the detail out, then replaces the branch's commits since the point where it left its base (`git merge-base <base> HEAD`) with one new commit holding the same work. That commit's message sums up the ones it replaces, without the detail. Then it reads the new history once more to make sure the detail is gone, and writes its report with `privateDetails: "settled"`, saying nothing about where it was.
- "Reviewing a plan" says a plan has no search for private details.
- The names of the developer's other projects are not given to the reviewer: it judges by reading.

**Isengard:**

- The Question ends the reviewer's run `asked`, with nothing pushed and no pull request, as every Question does today; `isengard answer` resumes the reviewer. No new outcome or code path is needed for that; check it with a test.
- `isengard answer` (`engine/src/answer.ts`) prints a reminder that the answer is published with the ticket. `answer.ts` has a lint baseline that must not grow: a one-line call or log only.
- The answered ticket finishes: the rebuilt branch's single commit reaches the pull request, with the report (ticket 02).

**Documents:** under "## Questions" in `engine/README.md`, the reviewer's Question about private details, its two answers, the rebuild of the branch, that the old commits stay in the developer's own Git objects and earlier run records until Git cleans them up and are never pushed, and that a ticket can now stop on such a Question also under the watch. In `docs/agents/working-on-palantir.md`, a line saying that the reviewer's search doesn't replace the scan before every push.

Covers stories 20 to 23, and the search of stories 17 and 18.

**Blocked by:** 02, 06

**Status:** done

- [x] `engine/roles/reviewer.md` has the search step before "Done when", covering the diff, the commit messages and the ticket file, with made-up values excluded
- [x] It asks one Question for all findings, after committing its other refinements, naming where each is without repeating it, with the options "It's fine" and "Remove it"
- [x] It describes the rebuild after "Remove it": one commit from the merge base with a message that sums up the old ones without the detail, then a second read of the new history
- [x] "Reviewing a plan" says a plan has no search
- [x] `isengard answer` prints the reminder that the answer is published with the ticket
- [x] `engine/README.md` and `docs/agents/working-on-palantir.md` say what the spec asks
- [x] `engine/test/questions.test.ts` shows that a reviewer asking about a private detail ends the run `asked` with nothing pushed; and that after "Remove it", with a fake agent that rebuilds the branch in a real Git repository, no pushed commit or commit message holds the planted detail and the ticket finishes with a pull request; `npm run check` passes in `engine/` and `npm test` passes at the root

## Comments

- Decision: the spec says `isengard answer` prints the reminder because "the answer is the developer's own text". Isengard can't tell a private-detail Question from any other, so the reminder is printed for every answer on a ticket or spec. If the reviewer thinks that is too noisy, the alternative is to print it only when the reviewer asked, which `lastAskedRun` can tell.
- The planted detail in the test must be plainly fake (no real name or key), since this repo is public.
- Decision: the search is a `### Private details` subsection of "Steps" in `engine/roles/reviewer.md`, after the line about running the project's checks, so it comes after the other refinements and before "Done when". The role file's section list is fixed, so it could not be a section of its own.
- Decision: the reminder reads "The answer is published with the ticket when its pull request opens: keep private details out of it." and is printed after "Answered question …" on every recorded answer, a ticket's or a spec's.
- Decision: `questions.test.ts`'s fake agent now takes the reply text and a shell per call, so the reviewer can reply with a report and run the rebuild only on its first resumed call (its retro runs `true`). The new tests push to a bare `origin` through a fake publisher that runs `git push`, so "nothing pushed" and "no pushed commit holds the detail" are read from the remote itself; the "Remove it" resume goes through `answer()`. The planted detail is the made-up `FAKE-SECRET-0000`.
- For the reviewer: a real agent's search and rebuild can't be tested with a fake agent; the spec's trial before the release (a made-up name and key planted in an early commit, answered "Remove it") covers that.
