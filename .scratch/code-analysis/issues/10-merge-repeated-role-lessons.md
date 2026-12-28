# 10: Update the existing role sentence when a lesson repeats it

**What to build:** Add one sentence to step 4 of `.claude/skills/lesson-review/SKILL.md`. When the role file already says nearly the same thing as the lesson, the proposed diff edits that sentence in place and adds no second sentence for the same guidance. Preserve the existing review and approval flow. Covers story 19.

**Blocked by:** None

**Status:** ready-for-agent

**Size:** small

- [ ] Step 4 tells the lesson review to merge a near-duplicate into the existing sentence. Its existing steps still apply.
- [ ] Inspect step 4 with an example of a role file and a nearly identical proposed lesson. Confirm the instructions call for one edit to the existing sentence, and run the engine's `npm run check`. The instruction change needs no engine release.
