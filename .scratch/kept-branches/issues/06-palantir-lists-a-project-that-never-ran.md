# 06: Palantír lists a project with Isengard installed that has never run

**What to build:** a project with Isengard installed appears in Palantír before its first run, with "No runs yet", its tickets and its Run button. See the spec's "Palantír: a project that has never run".

- `server.mjs`, `scan()`: also keep a project whose `node_modules/.bin/isengard` exists, even with no Sandcastle logs, no records, no session, no live watch and no setup issues. The installed check is already made further down (`isengardInstalled`); move it up so it can decide. A project without Isengard is listed only as today.
- `index.html`: such a project is shown on its place like any other. Where its runs would be listed, it says "No runs yet" (in every layout that lists runs per project). Its tickets and Run button come from `isengard tickets`, as for any project.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] A project with `node_modules/.bin/isengard` and no runs, records, session, watch or setup issues is in `/state` (the scan) and on the page
- [x] It says "No runs yet" where its runs would be, and shows its tickets and the Run button from `isengard tickets`
- [x] A project with only a `.scratch/` folder and no Isengard is not listed
- [x] Projects with runs show as before
- [x] Root tests (for the scan, as `test/home.test.mjs` starts the server on a scratch folder) cover a project with Isengard installed and no runs (listed) and one with only `.scratch/` (not listed), and a page test covers "No runs yet"; `npm test` passes at the root

## Comments

The engine is untouched, so `npm run check` in `engine/` was not re-run; root `npm test` passes. "No runs yet" shows in all three layouts (Council, Chronicle, Realms).
