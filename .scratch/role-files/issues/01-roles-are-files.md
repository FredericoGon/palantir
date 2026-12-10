# 01: Roles are Markdown files with a fixed shape, with the same meaning as today

**What to build:** Move the implementer and reviewer out of `engine/src/roles.ts` into `engine/roles/implementer.md` and `engine/roles/reviewer.md`, and the shared texts into `engine/roles/shared/` (`guidance.md`, `question.md`, `retro.md`) (spec, "Files", "Front matter", "Sections", "Includes", "Loading"). Each role file has front matter with only `provider`, `model` and `effort` (replacing `ROLE_DEFAULTS`), a `# Role: <name>` title, then exactly `## Purpose`, `## Inputs`, `## Steps`, `## Must never`, `## Done when`, `## When to ask a Question`, in that order; `## When to ask a Question` is `{{include question}}`. A line holding only `{{include <name>}}` is replaced by `shared/<name>.md`, one level deep. Isengard reads and checks every role file when it loads the configuration and fails, naming the file and the problem, on a missing or misplaced section, an unknown front matter key or a missing include. The available roles are the role files. The engine's `package.json` `files` gains `roles`, and the engine reads them relative to its own package. The roles' wording keeps its meaning: this ticket moves text into sections and adds nothing new (ticket 03 does). The lesson review skill (`.claude/skills/lesson-review/SKILL.md`) points at the role files and asks each proposed change to name the section it goes in.

**Blocked by:** none

**Status:** ready-for-agent

- [ ] `engine/roles/implementer.md`, `engine/roles/reviewer.md` and `engine/roles/shared/{guidance,question,retro}.md` exist, and the role texts in `roles.ts` are gone
- [ ] Every role file has the front matter and the six sections in order, with the same meaning as the old text
- [ ] Includes are replaced, one level deep
- [ ] A missing or misplaced section, an unknown front matter key or a missing include fails when the configuration loads, naming the file and the problem
- [ ] Front matter defaults reach the agent settings, and a project's `agents` settings still win
- [ ] The packed tarball contains `roles/`, and an installed Isengard runs a dry run with it
- [ ] The lesson review skill points at the role files and their sections
- [ ] The engine README says where roles live and what shape they have
- [ ] Tested through `buildPrompt`, configuration loading with a temporary roles folder, a dry run and the package test
