# 01: One place in Isengard builds the paths of specs and tickets

**What to build:** Isengard builds every path to a spec or a ticket in one module, from a `ticketsDir` value in its loaded config. Nothing changes for a project: the value is always `.scratch`, and `ticketsDir` in a project's config file is still refused as an unknown key. See part 1 of `.scratch/tickets-folder/spec.md`.

- **Config:** `Config` in `engine/src/config.ts` gets `ticketsDir: string`, `.scratch` in `DEFAULTS`.
- **Module:** a new one in `engine/src/core/`, for example `ticket-paths.ts`, with small functions for a feature's folder, its spec, its `issues` folder and a ticket file. They take `ticketsDir`, return paths relative to the project with `/`, and read nothing from disk.
- **Callers:** `roles.ts`, `answer.ts`, `overview.ts`, `retry.ts`, `plan.ts`, `tickets.ts`, `adapters/finish.ts` and `adapters/chat.ts` use it, also for the folder's name in the messages and prompts they write. Pass the value down from the config; no function falls back to `.scratch` on its own, so that a caller that forgets it fails to compile. `adapters/feature-state.ts`, which reads a feature's tickets from its remote branch, and the `tickets` command in `cli.ts`, whose formatter names the folder when there are no features, need the value too. It is not added to the `--json` output.
- Comments may still say `.scratch/` as the usual place.

Covers stories 6 and 7.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] In `engine/src`, only the default in `config.ts` has the folder's name in code; comments aside, a search for `.scratch` finds nothing else
- [ ] The module has unit tests, with `.scratch` and with a nested folder
- [ ] No text changes: prompts, messages, pull request bodies, records and `isengard tickets --json` are the same, word for word
- [ ] Existing tests change only where they call a function whose parameters changed; none of their expected values change
- [ ] `ticketsDir` in a project's config file is still refused as an unknown key
- [ ] The tests and `npm run check` in `engine/` pass
