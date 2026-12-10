# 04: Palantír lists every ticket and opens specs and tickets

**What to build:** Palantír's project view shows every ticket, grouped by feature, merged by ticket id from `isengard tickets --json` (status, readiness, reason) and records (runs, tokens, retros, pull request, open Question), replacing today's record-only TICKETS section (spec, "Palantír server" and "Palantír page"). New endpoints: `GET /tickets?project=<name>` runs the project's own `node_modules/.bin/isengard tickets --json` (`shell: false`) and returns the merged list; `GET /file?project=<name>&path=<path>` returns a Markdown file under the project's `.scratch/` (no `..`, no absolute path, `.md` only). The installed version is read from `node_modules/isengard/package.json`; a project with no Isengard, or one older than 0.6.0, shows its tickets from records as today, with a note naming the version it needs. Each feature opens its spec and each ticket its file in a reading pane, rendered as minimal Markdown (headings, paragraphs, lists, code, links) with all HTML escaped. `/state` stays as it is. Demo mode fakes a ticket in every state and a spec.

**Blocked by:** 01

**Status:** ready-for-agent

**Fixtures:** copied by a human from the engine built from `main` (after ticket 01), run as `isengard tickets --json` against a real project, into `test/fixtures/tickets/`, with the home folder replaced by `/home/dev` and no project names, before this ticket runs. Use them; don't hand-make the output.

- [ ] `/tickets` returns every ticket grouped by feature, merged with record data by id
- [ ] Council and Realms show the merged list, with each ticket's state and reason, in place of the TICKETS section
- [ ] A project without Isengard 0.6.0 shows tickets from records with a note
- [ ] `/file` serves `.md` files under `.scratch/` and refuses anything else
- [ ] Specs and ticket files open in a reading pane, with HTML escaped
- [ ] Demo mode fakes every ticket state and a spec
- [ ] Tested through `/tickets` and `/file` with a stub `isengard` that prints the copied real output
- [ ] Checked by eye against a real project (Palantír with `PORT=4399`)
