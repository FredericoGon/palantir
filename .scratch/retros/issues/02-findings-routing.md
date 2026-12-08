# 02: Findings go where they belong

**What to build:** Isengard sends each retro finding to its place (spec, "Isengard's home"). Role lessons go to `lessons/inbox/` and setup issues to `setup-issues/`, under `~/.isengard/` or `ISENGARD_HOME` when set, one markdown file each, named `<date>-<role>-<slug>.md`, with front matter (`kind`, `role`, `project`, `ticket`, `session`, run start time) and the finding's summary, detail and command as the body. Project lessons are the retro's own commits on the ticket branch. When a ticket's work committed nothing and its branch is removed, project lessons from its retros go to the lesson inbox instead, marked `project-lesson`. The session summary at the end of `isengard run` gains a "Setup issues" section listing each setup issue the session found, with its file.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] Role lessons and setup issues are written as one file each in the right folder under Isengard's home, with the front matter and body above
- [ ] `ISENGARD_HOME` overrides `~/.isengard`, and tests always set it
- [ ] Nothing from Isengard's home is ever written into the project or committed
- [ ] A project lesson from a ticket whose branch was removed lands in the inbox, marked `project-lesson`
- [ ] The session summary lists the session's setup issues
- [ ] The engine README describes Isengard's home and its folders
- [ ] Tested through the top-level `run()` with a temporary `ISENGARD_HOME`
