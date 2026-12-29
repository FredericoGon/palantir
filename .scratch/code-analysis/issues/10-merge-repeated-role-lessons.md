# 10: Update the existing role sentence when a lesson repeats it

**What to build:** Add one sentence to step 4 of `.claude/skills/lesson-review/SKILL.md`. When the role file already says nearly the same thing as the lesson, the proposed diff edits that sentence in place and adds no second sentence for the same guidance. Preserve the existing review and approval flow. Covers story 19.

**Blocked by:** None

**Status:** done

**Size:** small

- [x] Step 4 tells the lesson review to merge a near-duplicate into the existing sentence. Its existing steps still apply.
- [x] Inspect step 4 with an example of a role file and a nearly identical proposed lesson. Confirm the instructions call for one edit to the existing sentence, and run the engine's `npm run check`. The instruction change needs no engine release.

## Comments

- Added one sentence in step 4 of `.claude/skills/lesson-review/SKILL.md` right after reading the role file and its included shared files, covering near-duplicates in either the role file or an included shared file.
- Walked through step 4 with `engine/roles/implementer.md` (`## Must never`: `- Leave commented-out code or TODO comments behind.`) and a nearly identical proposed role lesson about removing leftover `FIXME` comments: step 4 produces one in-place edit to that existing sentence (`- Leave commented-out code, TODO or FIXME comments behind.`), adds no second sentence, and keeps the existing section naming, generic rewording, diff presentation, private-detail scan, and approval flow intact.
- Ran `cd engine && npm run check` (all 11 steps passed) and `npm test` (287/287 passed). No engine release needed.
