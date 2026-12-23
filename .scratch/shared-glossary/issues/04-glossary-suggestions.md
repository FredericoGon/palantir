# 04: Retros suggest changes to the shared glossary

**What to build:** when a project sets `glossary`, a role's retro can report a glossary suggestion, which always reaches the lesson inbox. Palantír names it on the run. See parts 5 and 7 of `.scratch/shared-glossary/spec.md`, and "Glossary suggestion" in `CONTEXT.md`.

- **New finding kind `glossary-suggestion`** wherever the engine lists the finding kinds. It is not a verdict for a failed command.
- **Retro prompt:** with the setting, every retro's prompt gains the text described in part 5. Without it, the prompt doesn't change, and a suggestion reported anyway is accepted.
- **Lesson inbox:** a suggestion goes there whatever `projectLessons` says, and whether or not the retro committed. Project lessons are held back as they are today.
- **Palantír:** `index.html` shows the kind as "glossary suggestion", with a chip colour of its own that can be read in light and dark, and the demo data gains one.
- **Docs:** `engine/README.md` says where suggestions go.

Covers story 6, and the report of a disagreement in story 8.

**Blocked by:** 03

**Status:** done

- [x] For a pipeline role, the merger and the fixer, a suggestion reaches the inbox from a retro that also committed a project lesson, with `projectLessons` at `commit` and at `inbox`
- [x] With `commit`, that project lesson is still held back
- [x] The inbox file has `kind: glossary-suggestion` and the same front matter as the other lessons
- [x] `glossary-suggestion` as a failed command's verdict is refused
- [x] The retro prompt has the extra text only when `glossary` is set, together with the `projectLessons` text when both apply
- [x] Palantír's demo shows the chip with its name
- [x] `engine/README.md` is updated; `npm test` at the root, and the tests and `npm run check` in `engine/`, pass

## Comments

- The chip's look in light and dark needs a human's eye when reviewing the pull request: start Palantír from the worktree with `PORT=4399 npm start`, enable `demo`, and check ticket `01`'s implementer retro findings for the teal (`--glossary: #1d7474`, white text) `GLOSSARY SUGGESTION` chip alongside `PROJECT LESSON`, `ROLE LESSON` and `SETUP ISSUE`.
- `GLOSSARY_RETRO_EXTRA` lives in `engine/src/core/glossary.ts` and is combined inside `retroExtra(mode, ownExtra, hasGlossary)` in `engine/src/core/project-lessons.ts` after any role-specific extra and before `INBOX_RETRO_EXTRA`, so `"projectLessons": "inbox"` keeps ending every retro prompt.
- `VERDICTS` in `engine/src/retro.ts` lists the four allowed command verdicts explicitly instead of spreading `KINDS`, so `glossary-suggestion` is accepted only in `findings` and refused in `failedCommands`.
