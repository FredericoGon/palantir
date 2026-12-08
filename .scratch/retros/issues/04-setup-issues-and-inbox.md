# 04: Palantír shows setup issues and the lesson inbox

**What to build:** Palantír reads Isengard's home (`~/.isengard/`, or `ISENGARD_HOME` when set). `/state` gains each project's open setup issues, matched to the project by the folder name in each file's front matter, and the number of lessons waiting in `lessons/inbox/`. Realms shows a project's open setup issues; Isengard's own map shows how many lessons are waiting. Palantír stays read-only: it never moves, edits or deletes these files (ADR 0003). A missing home folder shows no issues and no lessons. Demo mode fakes setup issues and an inbox.

**Blocked by:** 01, 02

**Status:** ready-for-agent

**Fixtures:** copied from a real 0.3.0-engine run into `test/fixtures/retros/` by a human before this ticket runs. Use them; don't hand-make records or inbox files.

- [ ] `/state` returns each project's open setup issues and the inbox count
- [ ] Realms shows a project's open setup issues; Isengard's map shows the inbox count
- [ ] A missing or empty Isengard home shows nothing and raises no error
- [ ] Palantír never writes to Isengard's home
- [ ] Demo mode fakes setup issues and lessons
- [ ] Tested through `/state` with a temporary `ISENGARD_HOME` holding files copied from what a real run writes
