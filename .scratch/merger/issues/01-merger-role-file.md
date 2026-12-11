# 01: The merger's role file

**What to build:** Isengard ships a fourth role, `engine/roles/merger.md`, in the fixed shape of ADR 0010. Its front matter is `provider: claude-code`, `model: opus`, `effort: medium`. Its body has the six sections, with `{{include guidance}}` in Inputs and `{{include question}}` in When to ask a Question, and the Steps, Done when and Must never from the spec ("The merger role file"):

- Steps: merge the given base commit into the ticket branch with `git merge`, never a rebase. For each conflict, read what each side meant to do (its commits, its ticket) before resolving it. During this merge "ours" is the ticket branch and "theirs" is the base. Never resolve a file by keeping one whole side without checking what the other side loses. Compare the ticket's changes before and after (the branch's diff against its old merge base, and against the new base) and explain any difference. Run the project's checks and tests, and fix what the merge broke with the smallest change.
- Done when: the merge is committed. When there were conflicts or other changes, the merge commit's message has a section listing each conflicted file, how it was resolved and why, any other change, and the test result.
- Must never: rebase, amend or rewrite existing commits; change behaviour beyond what the merge needs; change the ticket's status except to ask a Question or to restore it after an answer; push; comment on or merge the pull request; switch branches.
- Asking a Question: first abandon the merge with `git merge --abort`, since a Question can't be committed in the middle of one, then ask as every role does.

The merger is never part of a project's `pipeline`: a project that lists it there is refused when the config loads, with a message saying the merger runs only through `isengard merge`. Text only: no command runs the merger yet (ticket 04 does). The engine README lists the merger among the roles.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] `merger.md` loads and passes the shape check; its defaults are Opus with medium effort
- [ ] A project's `agents.merger` settings win over the role file's defaults
- [ ] The role includes the shared guidance and Question text, and its Steps, Done when and Must never say what is listed above
- [ ] A `pipeline` naming `merger` is refused with its reason
- [ ] The packed tarball contains `roles/merger.md`
- [ ] The engine README lists the merger role
- [ ] Covered by tests (`role-files.test.ts`, `project-config.test.ts`, `package.test.ts`; `questions.test.ts` if it checks every role's Question wording)

## Comments

- Refusing `merger` in a `pipeline` is my reading of "It is never part of a project's `pipeline`". The spec doesn't say how that is enforced; refusing at load is the cheapest way to make it hold. If the reviewer prefers it to be documented only, drop that criterion.
