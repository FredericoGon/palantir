# 09: Palantír shows merges in its history

**What to build:** Palantír (`server.mjs`, `index.html`) reads record version 7 (and still reads earlier versions). `/state` and `/tickets` include the merger's runs under their ticket (and under a feature's plan for `<feature>/plan`), with the merger's own character (the page already maps `merger` to one), and ticket records with `startedBy: "merge"`. Outcomes are shown in words: "merged", "look again", and "not merged" with its `reason`. A merge session is shown live while it runs, and Stop works on it as on any session.

The fixtures are the real ones from ticket 08 in `test/fixtures/merger/`; read them unchanged.

**Blocked by:** 08

**Status:** ready-for-human

- [x] `/state` and `/tickets` show a merger's runs under their ticket, and under a plan for `<feature>/plan`
- [x] The three new outcomes reach the page and are shown in words, `not-merged` with its reason
- [x] Records of versions 6 and below still read as before
- [x] Checked by eye on `PORT=4399`: the merger's runs and the outcomes in the ticket list and history
- [x] Covered by tests built on the real fixtures (prior art: `test/state.test.mjs`, `test/tickets.test.mjs`, `test/plan-state.test.mjs`)

## Comments

- Palantír already read the merger's runs and its character; the changes are small: the ticket's last `reason` and `startedBy` are kept, `/tickets` passes on each ticket's `branch` and each feature's `planBranch` (for the pull request chips of a later ticket), and the ticket card says "merged", "look again" or "not merged: <reason>".
- Tests in `test/merge-records.test.mjs` use the real fixtures unchanged. The page's wording is checked only by reading `index.html`; the by-eye check on `PORT=4399` is left for a human: look at the ticket list and history of a project holding `test/fixtures/merger/projects/demo/` as its records.
- Live merge sessions and Stop need no change: the session code is keyed on the run's role and ticket, not on the role's name.
- Review: checked by eye on `PORT=4399` with the fixtures and real projects. "(merge)" now shows only where the outcome doesn't already say it, and a ticket known only from its records keeps its branch.
