# 05: The lesson review lists glossary suggestions

**What to build:** `.claude/skills/lesson-review/SKILL.md` handles inbox files of kind `glossary-suggestion`. See part 6 of `.scratch/shared-glossary/spec.md`.

- The review lists them apart from role lessons and project lessons, each with its project, term, proposed wording and reason.
- The developer applies the ones they accept to the glossary themselves. The review never edits a glossary.
- When the developer says a suggestion is dealt with, applied or turned down, its file moves to `lessons/done/`. This needs no pull request, so the skill's rule about changing the inbox only after one is opened names this exception.
- Suggestions never enter the review's pull request.

Covers story 7.

**Blocked by:** 04

**Status:** ready-for-agent

**Size:** small

- [ ] The step that separates lessons by kind covers `glossary-suggestion`
- [ ] The skill says that it never edits a glossary, and that suggestions stay out of the pull request
- [ ] The skill says when a suggestion's file moves to `lessons/done/`, and its rules don't contradict that
- [ ] An inbox that holds only suggestions is still reviewed: they are listed, and no pull request is made
- [ ] The final report counts the suggestions still waiting
- [ ] `npm test` at the root and the tests in `engine/` still pass
