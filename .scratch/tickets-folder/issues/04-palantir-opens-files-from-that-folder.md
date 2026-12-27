# 04: Palantír opens specs and tickets from the project's own folder

**What to build:** in Palantír, opening a spec or a ticket works for a project that sets `ticketsDir`, and `/file` still serves nothing outside that one folder. See part 5 of `.scratch/tickets-folder/spec.md`.

- **Setting:** `serveFile` in `server.mjs` finds the folder from the project's `.isengard/config.json`, with `.isengard/config.local.json` on top, and `.scratch` when neither sets it. Today `readProjectConfig` reads only the committed file, and treats a broken file as an empty one. `/file` needs a reader of its own; the other callers of `readProjectConfig` keep the behaviour they have.
- **Rules:** the same as Isengard's (part 2 of the spec). Palantír has no dependencies and doesn't import Isengard's code, so it has its own copy of them; a comment on each side names the other.
- **Refusals:** an invalid setting, or a config file that can't be read, isn't valid JSON or isn't an object, gives an error that names `ticketsDir`, and no file. Never fall back to `.scratch/` or to the project folder.
- **Links:** the existing check on real paths stays, and the folder's own real path must be strictly inside the project's, outside its `.git` and `.isengard`. The real file must be an ordinary file that ends in `.md`.
- **Not covered:** `/file` reads the main checkout, as today, so a ticket that exists only in a watch's own checkout still can't be opened.

Covers stories 4, 5 and 6.

**Blocked by:** 03

**Status:** ready-for-agent

- [ ] With `docs/tickets`, a spec and a ticket in it are served, and a file in `.scratch/` is refused
- [ ] The value in `config.local.json` wins over the committed one
- [ ] For each value that Isengard refuses, nothing is served, not even from `.scratch/`
- [ ] A broken committed or local config file serves nothing; a missing one means the default
- [ ] Refused: a link that leads out of the folder, a link inside it to a file that isn't `.md`, and a tickets folder that is itself a link out of the project or into its `.git` or `.isengard`
- [ ] Every existing `/file` test passes unchanged
- [ ] `npm test` passes at the root
