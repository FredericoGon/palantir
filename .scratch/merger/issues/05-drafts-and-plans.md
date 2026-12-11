# 05: `isengard merge` accepts drafts with `--checked`, and plans

**What to build:** Two more kinds of pull request (spec, step 2 and step 7; user stories 8 and 11):

- **A draft whose ticket is `ready-for-human`.** Without `--checked`, `isengard merge` refuses, asking the developer to confirm they did the check the ticket leaves to them. With `--checked`, after the branch is up to date (step 6, with or without the merger), Isengard commits the ticket's status as `done` on the branch from a temporary worktree, as `isengard answer` does, pushes, takes the pull request out of draft (the `Publisher` gains this, `gh pr ready`), and merges it, following the checks rule from ticket 04 for the push. When the merger ran and the result is `look-again`, Isengard stops there as for any ticket (step 6 comes before step 7): the draft stays a draft and `ready-for-human`, and the second Merge needs `--checked` again.
- **A plan.** `isengard merge <feature>/plan` works on the plan branch `sandcastle/<feature>/plan`. Its status check reads the spec on the branch, which must be `planned`; anything else is refused with the reason.

The CLI accepts `--checked` and `<feature>/plan`. The engine README documents both.

**Blocked by:** 04

**Status:** ready-for-agent

- [ ] `--checked` marks a `ready-for-human` ticket `done` on its branch, takes the pull request out of draft and merges it
- [ ] A `ready-for-human` ticket without `--checked` is refused with its reason and nothing changes
- [ ] `isengard merge <feature>/plan` merges a plan whose spec is `planned`, and refuses one whose spec isn't
- [ ] A plan branch that is behind runs the merger like a ticket's
- [ ] A draft whose branch was behind ends `look-again` still a draft and `ready-for-human`, and a second merge with `--checked` finishes it
- [ ] The CLI usage and the engine README describe `--checked` and plans
- [ ] Covered by tests in `merge.test.ts` (prior art: `plan.test.ts`)

## Comments

- Step 7 comes after the `look-again` stop in step 6, so a draft whose branch was behind needs `--checked` on both Merges, and Palantír's draft confirmation shows both times. I followed that order as written: `done` is committed only by the merge that actually merges.
