# 04: Palantír shows setup issues and the lesson inbox

**What to build:** Palantír reads Isengard's home (`~/.isengard/`, or `ISENGARD_HOME` when set). `/state` gains each project's open setup issues, matched to the project by the folder name in each file's front matter, and the number of lessons waiting in `lessons/inbox/`. Realms shows a project's open setup issues; Palantír's header shows how many lessons are waiting, whatever is on the maps. Palantír stays read-only: it never moves, edits or deletes these files (ADR 0003). A missing home folder shows no issues and no lessons. Demo mode fakes setup issues and an inbox.

**Blocked by:** 01, 02

**Status:** done

**Fixtures:** copied from a real 0.3.0-engine run into `test/fixtures/retros/` by a human before this ticket runs. Use them; don't hand-make records or inbox files.

- [x] `/state` returns each project's open setup issues and the inbox count
- [x] Realms shows a project's open setup issues; the header shows the inbox count
- [x] A missing or empty Isengard home shows nothing and raises no error
- [x] Palantír never writes to Isengard's home
- [x] Demo mode fakes setup issues and lessons
- [x] Tested through `/state` with a temporary `ISENGARD_HOME` holding files copied from what a real run writes

## Comments

Changed in review: the inbox count first showed on whichever project sat on the Isengard map. With a real place config, that project had no runs, so the count showed nowhere. The inbox belongs to no project, so the count now sits in Palantír's header ("N lessons waiting") and shows whenever the inbox isn't empty.
