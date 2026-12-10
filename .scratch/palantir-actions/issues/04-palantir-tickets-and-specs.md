# 04: Palantír lists every ticket and opens specs and tickets

**What to build:** Palantír's project view shows every ticket, grouped by feature, merged by ticket id from `isengard tickets --json` (status, readiness, reason) and records (runs, tokens, retros, pull request, open Question), replacing today's record-only TICKETS section (spec, "Palantír server" and "Palantír page"). New endpoints: `GET /tickets?project=<name>` runs the project's own `node_modules/.bin/isengard tickets --json` (`shell: false`) and returns the merged list; `GET /file?project=<name>&path=<path>` returns a Markdown file under the project's `.scratch/` (no `..`, no absolute path, `.md` only). The installed version is read from `node_modules/isengard/package.json`; a project with no Isengard, or one older than 0.6.0, shows its tickets from records as today, with a note naming the version it needs. Each feature opens its spec and each ticket its file in a reading pane, rendered as minimal Markdown (headings, paragraphs, lists, code, links) with all HTML escaped. `/state` stays as it is. Demo mode fakes a ticket in every state and a spec.

**Blocked by:** 01

**Status:** ready-for-human

**Fixtures:** in `test/fixtures/tickets/` (see its README): real `isengard tickets --json` output for this repo and for a throwaway project covering the remaining states, with that project's records. Use them; don't hand-make the output.

- [x] `/tickets` returns every ticket grouped by feature, merged with record data by id
- [x] Council and Realms show the merged list, with each ticket's state and reason, in place of the TICKETS section
- [x] A project without Isengard 0.6.0 shows tickets from records with a note
- [x] `/file` serves `.md` files under `.scratch/` and refuses anything else
- [x] Specs and ticket files open in a reading pane, with HTML escaped
- [x] Demo mode fakes every ticket state and a spec
- [x] Tested through `/tickets` and `/file` with a stub `isengard` that prints the copied real output
- [ ] Checked by eye against a real project (Palantír with `PORT=4399`)

## Comments

- Needs a check by eye: run `PORT=4399 PROJECTS_DIR=<folder with a project that has Isengard 0.6.0+> node server.mjs` and in Council and Realms (also `?demo=1`) look at the feature list, state chips and reasons, the spec/ticket reading pane (HTML shown as text), and the note on a project without Isengard 0.6.0. I could not open a browser here. The page script parses, the Markdown renderer was run on hostile input, and `/tickets` and `/file` were run against this repo's real engine build.
- Decisions: `/tickets` falls back to records (with a note) also when `isengard tickets --json` fails or prints something unparsable. Tickets known only from records (e.g. a deleted file) are added under their feature with no state. `/file` takes the project-relative path as `specPath`/`path` give it (starting `.scratch/`) and refuses symlinks leading outside `.scratch/`. The page refreshes each project's list every 10 s, apart from the 1.5 s `/state` poll. Markdown links are limited to http(s).
