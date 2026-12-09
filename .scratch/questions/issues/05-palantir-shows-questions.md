# 05: Palantír shows open Questions

**What to build:** Palantír reads version 4 records. `/state` gains each project's open Questions: ticket, title, role, Question text, branch and when it was asked. A Question drops out once an `answer` record follows it. Council marks a ticket that has an open Question. A project's Realm lists its open Questions. Isengard's map shows how many are open across projects. Opening a Question shows it in full, with the agent's options and recommendation, and the ticket file and branch. Runs show `asked`, and whether they started `new`, `resumed` or `fresh`. Version 1 to 3 records read as before. Demo mode fakes an open Question, an answered one being resumed, and one answered without resuming. Palantír stays read-only in this ticket; the Answer box is ticket 06.

**Blocked by:** 01, 02

**Status:** done

**Fixtures:** copied by a human from a real run of the engine built from `main` (after tickets 01 and 02) into `test/fixtures/questions/`, with the home folder replaced by `/home/dev`, before this ticket runs. Use them; don't hand-make records.

- [x] `/state` returns each project's open Questions, and answered ones drop out
- [x] Council marks tickets with an open Question, Realms list them, and the header shows the count across projects
- [x] Opening a Question shows its text, options, recommendation, ticket file and branch
- [x] Runs show `asked` and how they started
- [x] Version 1 to 3 records show exactly as before
- [x] Demo mode fakes open, resuming and answered-only Questions
- [x] Tested through `/state` with the copied real records
- [x] Checked by eye against a real project's records (Palantír with `PORT=4399`)

## Comments

- Ticket title: records don't carry one, so `/state` reads the first `# ` heading of the ticket file in the project folder and falls back to the ticket id. On a branch not checked out, the title is the id.
- Run fixtures `start: fresh` reason is read from `startReason` (the engine's field name); the fixtures hold no `fresh` run, so that path is only checked against the engine's type.
- Isengard's "map" count is shown in the header line (`N questions open`).
- Not done: "checked by eye". I can't open a browser here. A human should run `PORT=4399 PROJECTS_DIR=test/fixtures/questions/projects node server.mjs` and also `?demo=1` in layouts A and C. The page script passes `node --check`, and `/state` is tested against the real records.
- Reviewer: status changed from `done` to `ready-for-human`, because the last criterion (checked by eye) is still open. Mark it done after the visual check.

**Checked by eye on 2026-12-09**, in Council and Realms, against the real fixtures (`PORT=4398` with `PROJECTS_DIR` set to them), against the real projects (`PORT=4399`), and in demo mode. Fixed on this branch first:

- The Question text showed raw markdown. It now renders bold and code, keeps its line breaks, and marks the recommendation.
- A run that asked read as "quest done" in the tales. It now reads "seeks counsel".
- A Question answered but not yet resumed only showed `asked`. `/state` now gives each ticket an `answered` (number, when, whether a resume started) until a run picks the answer up. Council and Realms show it as "answered · waiting for the next isengard run".
- The count across projects stays in the header, which every view shares. Isengard's map is one project's Realm, so it isn't the place for a count across all projects; the criterion now says header.
