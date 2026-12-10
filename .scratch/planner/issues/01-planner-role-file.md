# 01: The planner's role file, the spec checklist, and the reviewer's plan check

**What to build:** Isengard ships a third role, `engine/roles/planner.md`, in the fixed shape of ADR 0010, with front matter `provider: claude-code`, `model: opus`, `effort: medium`, and the Steps and Must never of the spec's "The planner role file". `engine/roles/shared/spec-checklist.md` holds the spec checklist (spec, "The spec checklist") and is included by the planner. The reviewer's `## Steps` gains a `### Reviewing a plan` subsection (spec, "Reviewing a plan"). Text only: no command runs the planner yet. The lesson review skill mentions the planner and the checklist among the files it may change.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] `planner.md` loads and passes the shape check; its defaults are Opus and medium effort, and a project's `agents` settings still win
- [x] The planner includes the spec checklist and the shared Question text
- [x] The reviewer has a `### Reviewing a plan` subsection, and its existing ticket steps are unchanged
- [x] The packed tarball contains `roles/planner.md` and `roles/shared/spec-checklist.md`
- [x] The engine README lists the planner role and the checklist's path in the installed package
- [x] Covered by tests (`role-files.test.ts`, `package.test.ts`)

## Comments

- The shared Question text says "ticket"; the planner's Inputs tell it to read "spec" there, so it asks on `spec.md`.
- The planner's `ready-for-human` line is worded "a check only a human can do" because `questions.test.ts` requires that phrase on every `ready-for-human` line in a role.
- Two existing tests (`run.test.ts` available-roles message) now list `planner`.
