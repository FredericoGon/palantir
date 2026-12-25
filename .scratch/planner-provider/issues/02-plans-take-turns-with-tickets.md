# 02: Count a plan's runs in the turn of providers

**What to build:** In `engine/src/records.ts`, `latestTicketProvider(projectDir)` (called without a ticket id) also counts the run records of a plan: the runs of a `<feature>/plan` ticket with the role `planner` or `reviewer`. Today it skips every ticket id ending in `/plan`. Merges and fixes stay excluded, including a merge of a plan's pull request (a `<feature>/plan` run with role `merger` or `merge`), and a `fixer` run. A call for one named ticket (`latestTicketProvider(dir, id)`, used by `engine/src/adapters/fix-refusals.ts`) gives the same answer as before, also for `<feature>/plan`.

`NOT_TICKET_ROLES` is also used by another function in `records.ts`, so don't change that set for this; put the new rule in a small helper (see `docs/agents/lessons.md` on `records.ts` and `no-unsafe-member-access`). Update the function's comment.

This makes plans and tickets take turns together everywhere the shared suggestion is used (`isengard run`, `--provider alternate`, `--dry-run`, `isengard quota --json` and `isengard tickets`), as ADR 0024 says.

Covers story 9.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Size:** small

- [ ] A plan's planner or reviewer run is the latest provider when it is the most recent run record, so the next ticket is suggested the provider after it
- [ ] A ticket's run moves the turn on for the next plan
- [ ] A merge of a plan's pull request and a fix do not move the turn
- [ ] `latestTicketProvider(dir, "<feature>/plan")` and `latestTicketProvider(dir, "<feature>/NN")` answer as before
- [ ] Tests in `engine/test/choice.test.ts`: change "the latest ticket's provider" test (it now expects plans to count) and add cases for the three rules above, through `latestTicketProvider` and through `suggestProviders`/`resolveProviderSuggestion` with run records written to `.isengard/runs.jsonl`
