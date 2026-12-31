---
name: lesson-review
description: Review the role lessons and glossary suggestions waiting in the lesson inbox, proposing changes to Isengard's role descriptions as one pull request and listing glossary suggestions for the developer to handle. Use when the developer asks for a lesson review, or wants to process retro lessons or glossary suggestions. Interactive only; never run unattended.
---

# Lesson review

A **lesson review** gathers the **role lessons** in the **lesson inbox**, rewords them generically and proposes changes to Isengard's role descriptions for the developer to approve: **one change per pattern**, for every clear pattern in the inbox. It also lists the **glossary suggestions** apart from role lessons and project lessons so the developer can decide on each one; it never edits a **shared glossary**, and suggestions never enter the pull request. This repo is public: nothing private may reach it.

Run this only in an interactive session started by the developer. Never edit a project or a shared glossary; only this repo changes.

Terms are defined in `CONTEXT.md`: Role, Retro, Lesson, Lesson inbox, Lesson review, Project lesson, Role lesson, Shared glossary, Glossary suggestion, Setup issue. Use them.

## Where things are

- Isengard's home is `$ISENGARD_HOME` if set, otherwise `~/.isengard`. Resolve it first and tell the developer which folder you are reading.
- Inbox: `<home>/lessons/inbox/`. Handled lessons and dealt-with glossary suggestions: `<home>/lessons/done/`.
- Each inbox file is a markdown file named `<date>-<role>-<slug>.md` with front matter (`kind`, `role`, `project`, `ticket`, `session`, `started`) and a body of summary, detail and command. For a `glossary-suggestion`, the summary names the term and the detail gives the proposed wording and reason.
- What a role lesson may change lives in the role files: `engine/roles/<role>.md` for one role (implementer, reviewer or planner), `engine/roles/shared/` for text roles share (`guidance.md`, `question.md`, and the planner's `spec-checklist.md`) and the retro text (`retro.md`). Each role file has the same sections in the same order: Purpose, Inputs, Steps, Must never, Done when, When to ask a Question.

## Steps

1. **Read the inbox.** List every `.md` file in the inbox and read each one. If the inbox is missing or empty, say so and stop.
2. **Separate by kind.**
   - `kind: project-lesson` files (from runs whose branch was removed) are not for this review. Show each to the developer, with its project, so they can apply it by hand in their own project. Leave them in the inbox. Do not edit any project.
   - `kind: glossary-suggestion` files are listed apart from role lessons and project lessons, each with its project, term, proposed wording and reason. The developer decides on each one and applies the ones they accept to the shared glossary themselves; never edit a glossary, and never include glossary suggestions in the review's pull request. When the developer says a suggestion is dealt with (applied or turned down), move its file from `lessons/inbox/` to `lessons/done/`, creating `done/` if needed; leave the rest in the inbox. Moving dealt-with suggestions needs no pull request.
   - `kind: role-lesson` files are what you review for a pull request to this repo. If there are no role lessons (for example, the inbox holds only glossary suggestions), still list the suggestions and move any the developer marks as dealt with, make no pull request, and skip steps 3–7 to go straight to step 8.
3. **Group.** Group related role lessons (same role, same underlying cause). Present the groups briefly, naming the files in each.
4. **Propose one change for each clear pattern.** Take every group with a clear, well-supported change, or the ones the developer picks; the rest stay for a later review. For each, read the current role file (and the shared files it includes) and draft the smallest edit that would have prevented the problem. When the role file or an included shared file already says nearly the same thing, merge the lesson into the existing sentence in place instead of adding a second one. Name the section the change goes in (for example "implementer, Must never"); a change to shared text says which roles it reaches. Reword it generically: it must make sense in any project. After inserting a sentence, reread the whole paragraph: words such as "this", "each" and "it" must still point to the right thing. Show the developer each exact diff and which lessons it handles.
5. **Scan for private details.** Before anything is committed, scan the proposed diffs, the branch name, the commit messages and the pull request text for:
   - project names and project folder names (compare against the `project` front matter of every file in the inbox and the folder names under the developer's projects directory);
   - local paths (`/home/`, `/Users/`, `~/`, drive letters, the home folder);
   - ticket ids and feature slugs from projects, session ids, usernames, emails, hostnames, URLs of private repos, tokens or credentials;
   - product, company or domain names that only a project would use.
   Reword anything found. Tell the developer exactly what you checked and what you found, even if nothing.
6. **Ask for approval.** Show the final wording of every change and the scan result. The developer approves or declines each one. Change nothing until then. If they ask for changes, edit and scan again. If they decline, stop and leave the role lessons in the inbox untouched (if any glossary suggestions were dealt with, still finish with step 8).
7. **On approval**, from this repo's main branch:
   1. Make a branch, such as `lesson-review/<short-generic-slug>`.
   2. Make one commit per approved change, editing its role file or shared file. Give it a generic message and the attribution the session requires. Do not mention lesson file names that contain project names.
   3. Review the branch commit by commit, then run the engine's checks and tests (see `engine/package.json`) once, on the last commit, and fix failures caused by the edits.
   4. Push and open one pull request on this repo (`gh pr create`) describing each change generically.
   5. Move the handled role lessons (only those) from `lessons/inbox/` to `lessons/done/`, creating `done/` if needed. Unhandled role lessons stay in the inbox.
8. **Report.** Give the pull request URL (if one was opened), the role lessons and glossary suggestions moved to `lessons/done/`, the role lessons still waiting, the count of glossary suggestions still waiting in the inbox, and any project lessons the developer should apply by hand.

## Rules

- Never run unattended, never edit a project or a shared glossary, never push without approval.
- Never copy a lesson's text verbatim into the repo without rewording and scanning it, and never include a glossary suggestion in the pull request.
- Never change the inbox before the pull request is opened, except to move a `glossary-suggestion` file to `lessons/done/` once the developer says it is dealt with (applied or turned down).
