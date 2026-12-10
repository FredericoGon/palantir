# 06: Palantír answers a Question on a spec

**What to build:** A spec's open Question shows in Palantír with the same Answer box as a ticket's, on its feature. `POST /answer` accepts a feature name in place of a ticket and runs the project's installed Isengard with `answer <feature>`, resuming as for tickets (spec, "Palantír"). The real fixtures from 05 gain a session whose planner asked a Question, copied the same way before an agent runs this.

**Blocked by:** 05

**Status:** ready-for-agent

- [ ] A spec's open Question shows on its feature with an Answer box
- [ ] `POST /answer` with a feature answers the spec's Question, and refuses one with no open Question
- [ ] Checked by eye on `PORT=4399`
- [ ] Covered by tests built on the real fixtures (prior art: `test/answer.test.mjs`)
