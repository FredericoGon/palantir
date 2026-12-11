# 09: Palantír shows merges in its history

**What to build:** Palantír (`server.mjs`, `index.html`) reads record version 7 (and still reads earlier versions). `/state` and `/tickets` include the merger's runs under their ticket (and under a feature's plan for `<feature>/plan`), with the merger's own character (the page already maps `merger` to one), and ticket records with `startedBy: "merge"`. Outcomes are shown in words: "merged", "look again", and "not merged" with its `reason`. A merge session is shown live while it runs, and Stop works on it as on any session.

The fixtures are the real ones from ticket 08 in `test/fixtures/merger/`; read them unchanged.

**Blocked by:** 08

**Status:** ready-for-agent

- [ ] `/state` and `/tickets` show a merger's runs under their ticket, and under a plan for `<feature>/plan`
- [ ] The three new outcomes reach the page and are shown in words, `not-merged` with its reason
- [ ] Records of versions 6 and below still read as before
- [ ] Checked by eye on `PORT=4399`: the merger's runs and the outcomes in the ticket list and history
- [ ] Covered by tests built on the real fixtures (prior art: `test/state.test.mjs`, `test/tickets.test.mjs`, `test/plan-state.test.mjs`)
