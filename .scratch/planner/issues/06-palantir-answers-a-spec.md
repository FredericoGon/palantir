# 06: Palantír answers a Question on a spec

**What to build:** A spec's open Question shows in Palantír with the same Answer box as a ticket's, on its feature. `POST /answer` accepts a feature name in place of a ticket and runs the project's installed Isengard with `answer <feature>`, resuming as for tickets (spec, "Palantír"). The real fixtures from 05 gain a session whose planner asked a Question, copied the same way before an agent runs this.

**Blocked by:** 05

**Status:** ready-for-human

- [x] A spec's open Question shows on its feature with an Answer box
- [x] `POST /answer` with a feature answers the spec's Question, and refuses one with no open Question
- [ ] Checked by eye on `PORT=4399`
- [x] Covered by tests built on the real fixtures (prior art: `test/answer.test.mjs`)

## Comments

- Fixtures: the real ones from 05 already hold a plan session whose planner asked a Question (`languages/plan`, open) and one answered (`report/plan`), so I added none; `test/answer.test.mjs` reads their `runs.jsonl`.
- `POST /answer` takes `feature` in place of `ticket`: it looks for the open Question under `<feature>/plan` and runs `isengard answer <feature>` (with `--no-resume` for Answer only). A feature name with `/` or `..` gets 400; one with no open Question gets 409 and runs nothing.
- The page's Answer box on a plan's Question sends `feature`; its footer says "spec" instead of "ticket file".
- Not checked by eye (no browser here). Check on `PORT=4399` with the `plan-trial` fixture project: the open Question of `languages` shows on its feature with an Answer box, and answering it works.
