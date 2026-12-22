# 02: Ticket key in pull request titles

**What to build:** a project can set `ticketKey` in `.isengard/config.json`, and every pull request title Isengard opens then starts with the key taken from the feature's folder name. See part 2 of `.scratch/first-trial-fixes/spec.md`; this ticket covers the setting, the key and the titles. Prompts, commits and the commit warning are ticket 03.

- **Config:** new optional key `ticketKey` in `engine/src/config.ts` (and the `Config` type): a regular expression as a non-empty string, such as `"PRJ-\\d+"`. When the config loads, refuse a value that is not a non-empty string, an invalid expression, or one that matches empty text, with a `ConfigError` that names the key. A project without the key behaves as today.
- **The key:** a small helper in a new module under `engine/src/core/` (for example `engine/src/core/ticket-key.ts`) returns the first match of the pattern in the feature's folder name, ignoring case, written in capitals, or undefined when there is no pattern or no match. The feature `prj-123-export` with `"PRJ-\\d+"` gives `PRJ-123`.
- **Titles:** a helper in `engine/src/core/` builds every pull request title. With a key: `<key>: <ticket title>` (for example `PRJ-123: 01: Export as CSV`), replacing the feature name, for the normal and the `check-failed` pull request; a plan's title becomes `<key>: <feature>: tickets`. Without a key: today's titles, `<feature>: <ticket title>` and `<feature>: tickets`. Today's titles are built in `runTicket` in `engine/src/session.ts` (normal, `check-failed`, and the plan's `ticket.title`, which `planTicket` in `engine/src/tickets.ts` sets to `<feature>: tickets`).
- **No match:** when `ticketKey` is set but does not match the feature name, titles stay as today and Isengard prints one warning for the ticket, naming the pattern and the feature.
- **Docs:** `engine/README.md` describes `ticketKey`, where the key comes from and the title format.

Covers story 2 (titles).

**Blocked by:** None (can start immediately)

**Status:** done

- [x] With `ticketKey` set and a matching feature name, the normal, the `check-failed` and the plan pull request titles start with the key in capitals, as the spec gives them
- [x] With `ticketKey` set and no match, titles are today's and one warning is printed for the ticket
- [x] Without `ticketKey`, titles are unchanged
- [x] An invalid expression, a pattern that matches empty text, an empty string and a non-string are each refused when the config loads, with a message naming `ticketKey`
- [x] `engine/README.md` documents the key and the titles
- [x] Tests cover each case above through `run` and `plan` with a fake agent and a fake publisher (titles read from the publisher's request), plus unit tests of the core helpers; `npm run check` in `engine/` passes

## Comments

- Read `docs/agents/lessons.md` first: `runTicket` is at its lint limits, so build the titles in the core helper and keep the change in `runTicket` to one-line calls.
- Decision: the key is worked out once per ticket, where the ticket starts in `runTicket` (or a helper it calls), so ticket 03 can reuse the same value for prompts and the commit check.
- "Matches empty text" is tested by matching the pattern against `""`.
- Decision: the helpers live in `engine/src/core/ticket-key.ts` (`ticketKey`, `ticketKeyFor`, which warns on no match, `pullRequestTitle` and `ticketKeyProblem`, which the config loader uses). `runTicket` works the key out once, as `key`, right after `warn` is set, so ticket 03 can reuse it; the three title lines became `pullRequestTitle(ticket, key)`.
- Decision: the no-match warning reads `ticketKey pattern "<pattern>" does not match feature "<feature>"; ...` and goes through `warn`, once per ticket (also for a plan).
- Tests: `engine/test/core-ticket-key.test.ts` (unit) and `engine/test/ticket-key.test.ts` (through `run` and `plan` with a fake agent and publisher, including each refused value).
