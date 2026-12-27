# 01: One place in Isengard builds the paths of specs and tickets

**What to build:** Isengard builds every path to a spec or a ticket in one module, from a `ticketsDir` value in its loaded config. Nothing changes for a project: the value is always `.scratch`, and `ticketsDir` in a project's config file is still refused as an unknown key. See part 1 of `.scratch/tickets-folder/spec.md`.

- **Config:** `Config` in `engine/src/config.ts` gets `ticketsDir: string`, `.scratch` in `DEFAULTS`.
- **Module:** a new one in `engine/src/core/`, for example `ticket-paths.ts`, with small functions for a feature's folder, its spec, its `issues` folder and a ticket file. They take `ticketsDir`, return paths relative to the project with `/`, and read nothing from disk.
- **Callers:** `roles.ts`, `answer.ts`, `overview.ts`, `retry.ts`, `plan.ts`, `tickets.ts`, `adapters/finish.ts` and `adapters/chat.ts` use it, also for the folder's name in the messages and prompts they write. Pass the value down from the config; no function falls back to `.scratch` on its own, so that a caller that forgets it fails to compile. `adapters/feature-state.ts`, which reads a feature's tickets from its remote branch, and the `tickets` command in `cli.ts`, whose formatter names the folder when there are no features, need the value too. It is not added to the `--json` output.
- Comments may still say `.scratch/` as the usual place.

Covers stories 6 and 7.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] In `engine/src`, only the default in `config.ts` has the folder's name in code; comments aside, a search for `.scratch` finds nothing else
- [x] The module has unit tests, with `.scratch` and with a nested folder
- [x] No text changes: prompts, messages, pull request bodies, records and `isengard tickets --json` are the same, word for word
- [x] Existing tests change only where they call a function whose parameters changed; none of their expected values change
- [x] `ticketsDir` in a project's config file is still refused as an unknown key
- [x] The tests and `npm run check` in `engine/` pass

## Comments

The tickets command shares one loaded feature config between discovery and the text formatter, keeping the folder out of the JSON schema. The plan pull request uses the spec path already stored on the plan's ticket.

On a throwaway Git repo, compared text and JSON for empty and populated projects, role prompts, and the plan pull request body against the base version. Both config files rejected `ticketsDir` as an unknown key. An internal nested path reached discovery, Git reads, and formatting. The engine check and root tests passed.
