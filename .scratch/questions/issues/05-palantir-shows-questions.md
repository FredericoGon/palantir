# 05: Palantír shows open Questions

**What to build:** Palantír reads version 4 records. `/state` gains each project's open Questions: ticket, title, role, Question text, branch and when it was asked. A Question drops out once an `answer` record follows it. Council marks a ticket that has an open Question. A project's Realm lists its open Questions. Isengard's map shows how many are open across projects. Opening a Question shows it in full, with the agent's options and recommendation, and the ticket file and branch. Runs show `asked`, and whether they started `new`, `resumed` or `fresh`. Version 1 to 3 records read as before. Demo mode fakes an open Question, an answered one being resumed, and one answered without resuming. Palantír stays read-only in this ticket; the Answer box is ticket 06.

**Blocked by:** 01, 02

**Status:** ready-for-agent

**Fixtures:** copied by a human from a real run of the engine built from `main` (after tickets 01 and 02) into `test/fixtures/questions/`, with the home folder replaced by `/home/dev`, before this ticket runs. Use them; don't hand-make records.

- [ ] `/state` returns each project's open Questions, and answered ones drop out
- [ ] Council marks tickets with an open Question, Realms list them, and Isengard's map shows the count
- [ ] Opening a Question shows its text, options, recommendation, ticket file and branch
- [ ] Runs show `asked` and how they started
- [ ] Version 1 to 3 records show exactly as before
- [ ] Demo mode fakes open, resuming and answered-only Questions
- [ ] Tested through `/state` with the copied real records
- [ ] Checked by eye against a real project's records (Palantír with `PORT=4399`)
