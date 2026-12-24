# 10: Palantír shows the merge step, a failed merge's reason, and the new question

**What to build:** Palantír (`server.mjs`, `index.html`) shows where a merge is and why it failed, and its question before a merge tells what may start. See the spec's "Live status and Palantír".

- **The step**: `sessionHeadline` in `index.html` shows `current.mergeStep` in words (for example "updating with Git", "running the check", "checking the base", "the merger is resolving", "waiting for GitHub's checks"). Without the field, it shows what it shows today. `readSession` in `server.mjs` already passes `current` through; check that the field reaches the page.
- **A failed merge**: for a `not-merged` ticket, Palantír shows the `reason`, which names the failed commands (`outcomeWord` already appends it). It never sends the check output to the page: the ticket record's new `merge` object (tickets 02 and 03) holds it, so don't forward that object, or forward only its command names and results. The page says where the output is (`.isengard/runs.jsonl` in the project), which the reason already says; make sure it shows in full.
- **The question before a merge** (`confirmText` for `merge` in `index.html`) says that an agent starts, and spends tokens, only on a conflict or a failed check, and no longer says that resolving conflicts always needs a second click. It may say that a merge can take as long as the check plus up to 20 minutes for GitHub.
- Merge can be clicked again after a failure, as today.

Read `docs/agents/lessons.md` first: it lists where helpers must sit in `index.html` for the root tests' slices, and that `server.mjs`'s `mergeTicket` forwards fields by name.

Fixtures: make the `not-merged` record with a `merge` object from a real run of this repository's engine build (tickets 02 and 03) on a throwaway project, with paths and names replaced as `docs/agents/working-on-palantir.md` says, and put it under `test/fixtures/merger/`.

Covers story 18 (Palantír's part) and story 16's "kept on my machine".

**Blocked by:** 09

**Status:** ready-for-agent

- [ ] Each of the five steps shows in words while a merge runs, and a status without `mergeStep` shows as today
- [ ] A `not-merged` ticket shows its reason with the failed commands, and no `GET` response from `server.mjs` holds the check output
- [ ] The question before a merge says that an agent starts only on a conflict or a failed check
- [ ] Merge can still be clicked after a failed merge
- [ ] Tests in `test/merge-records.test.mjs` (a failed merge, from the real fixture) and `test/state.test.mjs` (each step, and a status without one) pass with `npm test` at the root, and the page was checked by eye with `PORT=4399 npm start`
