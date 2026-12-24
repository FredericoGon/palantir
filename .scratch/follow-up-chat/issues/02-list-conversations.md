# 02: List the conversations of a ticket's runs

**What to build:** `isengard chat <feature>/<NN | plan> --list [--json]` shows which finished runs of a ticket a developer could chat with, how large each conversation is, and why any of them can't be opened. It only reads. See "Which conversations are offered" and "`--list --json`" in `.scratch/follow-up-chat/spec.md`.

- **Conversations** come from the ticket's run records, newest first, whatever their outcome. Records that share a conversation are shown once, as the latest of them.
- **Reasons** it can't be opened: no conversation id in the record, the file is gone (checked through the provider's own `sessionStorage`), another provider, or the provider's program is not on the `PATH`. Until ticket 04, an Antigravity conversation has the reason that chats with it are not supported yet.
- **Size** is read from the logs in `.sandcastle/logs/` by the spec's rule: the first attempt that starts at or after the record's start and before that role's next run on the ticket. `Context window: 173k` is 173000.
- **`--json`** has the shape in the spec. `continuesEarlierChat` is false for now. `working` uses the live claim, which this command never takes.
- Without `--list`, the command says for now that opening a chat comes later. Ticket 03 replaces that.
- The rules go in `engine/src/core/chat.ts`, without file access; reading records and logs goes in `engine/src/adapters/chat.ts`.

Covers stories 4, 6 and 11 for the list.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] Committed, failed, older and plan runs are listed, newest first, each with role, time, outcome, provider, model and size
- [x] Runs that share a conversation appear once
- [x] Each reason appears for a conversation that has it, and `canOpen` is false
- [x] Size is right for a log with one attempt, with several, and with a retro log, and unknown when there is no size line. The fixtures are real logs, scrubbed as `docs/agents/working-on-palantir.md` says
- [x] An unknown ticket, and a ticket without runs, get a clear message
- [x] Listing changes no file and works while a claim is held, with `working` true
- [x] `models` starts with the run's own model and has no duplicates
- [x] Tests cover all of this; the tests and `npm run check` in `engine/` pass

## Comments

- **Ticket lookup**: `listChat` loads config directly with `loadConfig` (not `loadFeatureConfig`) so listing works regardless of the currently checked-out branch, even in projects with `featureBranch`. A ticket with run records is always accepted; one without run records is accepted if its ticket file or plan `spec.md` exists under `.scratch/` in the project folder or `.sandcastle/base`, and otherwise rejected with a clear error.
- **Reason precedence**: checked in order — missing conversation id, missing/unsupported provider, Antigravity (temporary "not supported yet" until ticket 04), missing session file via the provider's own `sessionStorage.existsOnHost(realpath(cwd), id)`, and provider CLI missing from `PATH`.
- **Null conversation ids**: runs without an `agentSession` are not deduplicated against each other; each appears as its own entry with `id: null` and `canOpen: false`.
- **Models list**: puts the run's own model first, then other configured role models for that provider (primary models before `smallModel`), then `sonnet` and `haiku` for `claude-code`, deduplicated preserving first occurrence.
- **Real output check**: ran `isengard chat --list` (and `--json`) against real scrubbed project fixtures in `test/fixtures/questions/projects/questions-trial`, `test/fixtures/merger/projects/demo`, and `test/fixtures/retros/projects/palantir`.

