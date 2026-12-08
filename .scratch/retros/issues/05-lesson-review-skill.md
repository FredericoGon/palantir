# 05: The lesson review skill

**What to build:** A skill committed at `.claude/skills/lesson-review/SKILL.md` (spec, "Lesson review"). Started by a developer in an interactive session in this repo, it reads the lesson inbox in Isengard's home, groups related role lessons, rewords them generically and proposes one change to Isengard's role descriptions (a role's text or the shared retro text) for the developer to approve. Before anything is committed it scans the proposed change for project names, local paths and other private details. On approval it makes a branch, commits, opens a pull request on this repo and moves the handled lessons to `lessons/done/`. Project lessons in the inbox are shown for the developer to apply by hand in their own project. It never runs unattended and never edits a project.

**Blocked by:** 02

**Status:** done

- [x] The skill exists, follows the repo's skill conventions, and uses the glossary's terms
- [x] It proposes one change at a time and changes nothing without the developer's approval
- [x] It scans the proposed wording for private details before committing, and says what it checked
- [x] Handled lessons move to `lessons/done/`; unhandled ones stay in the inbox
- [x] It respects `ISENGARD_HOME`
- [x] Checked by a human running it once on a real inbox holding the first role lesson (spec, Testing Decisions)

## Comments

The last criterion (a human running the skill once on a real inbox) is left unticked: it needs the developer to run it, so the ticket waits for a human.

Run once on 2026-12-08 on a real inbox of three role lessons, including the first one. It grouped them, proposed one change to the implementer role, scanned it for private details (none found), and on approval opened #39 and moved only the handled lesson to `done/`. The other two stay in the inbox.
