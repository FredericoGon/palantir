# 11: Describe both of the merger's starts in its role

**What to build:** `engine/roles/merger.md` describes what the merger is now started for. See the spec's "The role" and ADR 0026.

- It describes both starts: resolving a conflict when merging the base, and fixing a check that a clean merge broke, where the merge is already committed and the prompt lists the failed commands.
- It says that Isengard runs the project's check afterwards, and that the merger should still run it itself.
- It must never loosen the project's standards (edit their configuration, grow a baseline, add an ignore or relax a rule) or repair what was already broken on the base.
- Its "Done when" and "When to ask a Question" fit both starts: after a failed check there is no merge to abort before asking.
- Keep the steps that still hold (merge the given base commit, never rebase, ours and theirs, explain each conflict) in their order.

Covers stories 9, 10 and 11 (the role's part).

**Blocked by:** 03

**Status:** ready-for-agent

**Size:** small

- [ ] The role names both starts and what to do in each
- [ ] It says Isengard runs the check afterwards and that the merger should run it too
- [ ] It forbids loosening the standards and repairing a broken base
- [ ] Asking a Question is described for both starts
- [ ] `engine/test/role-files.test.ts` and the merge tests still pass (update any that quote the old wording), and `npm run check` passes in `engine/`
