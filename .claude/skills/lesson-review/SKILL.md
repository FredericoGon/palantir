---
name: lesson-review
description: Review the role lessons waiting in the lesson inbox and propose one change to Isengard's role descriptions as a pull request. Use when the developer asks for a lesson review, or wants to process retro lessons. Interactive only; never run unattended.
---

# Lesson review

A **lesson review** gathers the **role lessons** in the **lesson inbox**, rewords them generically and proposes **one change** to Isengard's role descriptions for the developer to approve. This repo is public: nothing private may reach it.

Run this only in an interactive session started by the developer. Never edit a project; only this repo changes.

Terms are defined in `CONTEXT.md`: Role, Retro, Lesson, Lesson inbox, Lesson review, Project lesson, Role lesson, Setup issue. Use them.

## Where things are

- Isengard's home is `$ISENGARD_HOME` if set, otherwise `~/.isengard`. Resolve it first and tell the developer which folder you are reading.
- Inbox: `<home>/lessons/inbox/`. Handled lessons: `<home>/lessons/done/`.
- Each lesson is a markdown file named `<date>-<role>-<slug>.md` with front matter (`kind`, `role`, `project`, `ticket`, `session`, `started`) and a body of summary, detail and command.
- What a lesson may change lives in the role files: `engine/roles/<role>.md` for one role (implementer, reviewer or planner), `engine/roles/shared/` for text roles share (`guidance.md`, `question.md`, and the planner's `spec-checklist.md`) and the retro text (`retro.md`). Each role file has the same sections in the same order: Purpose, Inputs, Steps, Must never, Done when, When to ask a Question.

## Steps

1. **Read the inbox.** List every `.md` file in the inbox and read each one. If the inbox is missing or empty, say so and stop.
2. **Separate by kind.**
   - `kind: project-lesson` files (from runs whose branch was removed) are not for this review. Show each to the developer, with its project, so they can apply it by hand in their own project. Leave them in the inbox. Do not edit any project.
   - `kind: role-lesson` files are what you review.
3. **Group.** Group related role lessons (same role, same underlying cause). Present the groups briefly, naming the files in each.
4. **Pick one group and propose one change.** Choose the group with the clearest, best-supported change, or the one the developer picks. Read the current role file (and the shared files it includes) and draft the smallest edit that would have prevented the problem. Name the section the change goes in (for example "implementer, Must never"); a change to shared text says which roles it reaches. Reword it generically: it must make sense in any project. Show the developer the exact diff and which lessons it handles. One change per review; the rest stay for the next one.
5. **Scan for private details.** Before anything is committed, scan the proposed diff, the branch name, the commit message and the pull request text for:
   - project names and project folder names (compare against the `project` front matter of every lesson in the inbox and the folder names under the developer's projects directory);
   - local paths (`/home/`, `/Users/`, `~/`, drive letters, the home folder);
   - ticket ids and feature slugs from projects, session ids, usernames, emails, hostnames, URLs of private repos, tokens or credentials;
   - product, company or domain names that only a project would use.
   Reword anything found. Tell the developer exactly what you checked and what you found, even if nothing.
6. **Ask for approval.** Show the final wording and the scan result. Change nothing until the developer approves. If they ask for changes, edit and scan again. If they decline, stop and leave the inbox untouched.
7. **On approval**, from this repo's main branch:
   1. Make a branch, such as `lesson-review/<short-generic-slug>`.
   2. Edit the role file or shared file with the approved change. Run the engine's checks and tests (see `engine/package.json`) and fix failures caused by the edit.
   3. Commit with a generic message and the attribution the session requires. Do not mention lesson file names that contain project names.
   4. Push and open a pull request on this repo (`gh pr create`) describing the change generically.
   5. Move the handled lessons (only those) from `lessons/inbox/` to `lessons/done/`, creating `done/` if needed. Unhandled lessons stay in the inbox.
8. **Report.** Give the pull request URL, the lessons moved, the lessons still waiting, and any project lessons the developer should apply by hand.

## Rules

- Never run unattended, never edit a project, never push without approval.
- Never copy a lesson's text verbatim into the repo without rewording and scanning it.
- Never change the inbox before the pull request is opened.
