# 03: A project sets its tickets folder with `ticketsDir`

**What to build:** a project sets `ticketsDir` in `.isengard/config.json`, and every Isengard command finds its specs and tickets there. See parts 2, 3, 4 and 6 of `.scratch/tickets-folder/spec.md`.

- **Setting:** an optional string, checked when the config loads, with the refusals and the short form listed in part 2 of the spec. The check goes in the module that ticket 01 added, or next to it in `engine/src/core/`. `config.local.json` replaces the committed value.
- **Commands:** ticket 01 already passes the value everywhere. Prove it with another folder for each command listed in the spec's Testing Decisions, and fix what still assumes `.scratch`.
- **Staging:** `answer.ts` and `adapters/pull-request-branch.ts` run `git add -- <ticket path>`, where Git still reads characters such as `[` as a pattern. Stage the path literally with `git --literal-pathspecs`.
- **Role file:** `engine/roles/planner.md` says "the specs and tickets" where it names `.scratch/` as left out of a small ticket's size.
- **Docs:** `engine/README.md` describes the key, its rules and how to move an existing project. Where it names `.scratch/` as the only place, it says "by default".

Covers stories 1, 2, 3 and 6.

**Blocked by:** 01, 02

**Status:** ready-for-agent

- [ ] Each value that part 2 of the spec refuses stops with a message that names `ticketsDir` and says why
- [ ] `./docs/tickets/` and `docs/tickets` give the same paths everywhere
- [ ] With `docs/tickets`, tests cover `tickets`, `run`, `plan`, `answer` on a ticket and on a spec, `retry`, `fix`, `merge`, `chat`, `finish` and a watch's own checkout
- [ ] In those tests, no prompt, message, record or pull request text names `.scratch`
- [ ] A project with both folders uses only the one it set
- [ ] With a folder such as `docs/[tickets]`, answering and setting a status commit the ticket's file and no other
- [ ] Without the setting, nothing changes except the planner's one reworded line
- [ ] `engine/README.md` is updated; the tests and `npm run check` in `engine/` pass
