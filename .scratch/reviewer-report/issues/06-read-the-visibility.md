# 06: Read the repository's visibility and tell the reviewer what to look for

**What to build:** Isengard finds out once per session whether the project's repository is public, and the reviewer's prompt says which private details to look for. The reviewer's search itself is ticket 07. See the spec's "Private details".

- `Publisher` in `engine/src/publisher.ts` gains `readVisibility({ cwd })`, which runs `gh repo view --json visibility` for the repository the pull request opens in. `PRIVATE` and `INTERNAL` count as not public. Anything else, an error included, counts as public. It never rejects. In `ghPublisher`, write it as a plain method returning a promise, not `async` (see `docs/agents/lessons.md` on `publisher.ts`'s baseline). Every fake publisher in the tests that implements `Publisher` needs the new method.
- Isengard asks once per session, on the host, before the first reviewer run, and only when the pipeline has a `reviewer`. A dry run doesn't ask. A session with no ticket that reaches the reviewer may skip asking.
- `buildPrompt` in `engine/src/roles.ts` gains a detail in `RunDetails`, and for a reviewer on a ticket the Context gets one line: either look for passwords and keys only (not public), or for passwords and keys and also for names of people, other projects and work details (public or unknown). Other roles and plans get no line.
- Put the session-level asking in a small helper outside `runTicket`'s loop (`session.ts` baselines; see `docs/agents/lessons.md`), and pass the result into the `buildPrompt` calls the loop already makes without adding nesting.

Covers stories 17 to 19 (the lookup and the prompt; the search itself is ticket 07).

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] `readVisibility` resolves to not public for `PRIVATE` and `INTERNAL`, and to public for `PUBLIC`, an unknown value and a `gh` error
- [ ] A session with a reviewer in its pipeline asks once, before the first reviewer run, however many tickets it runs; a session without a reviewer and a dry run never ask
- [ ] The reviewer's prompt for a ticket says to look for passwords and keys only when the repository is not public, and for names of people, other projects and work details as well otherwise
- [ ] The implementer's prompt and a plan's prompts have no such line
- [ ] `engine/test/finish-publisher.test.ts` covers public, private, internal, an error and an unknown value with the stub `gh`; `engine/test/role-files.test.ts` checks the prompt line for each case; a `run()` test checks the lookup happens once and not on a dry run; `npm run check` passes in `engine/`

## Comments

- Decision: the stub `gh` in tests should reject arguments it doesn't expect, so a wrong flag can't pass (see the `gh api` lesson in `docs/agents/lessons.md`). Check `gh repo view --help` for `--json visibility` before relying on it.
