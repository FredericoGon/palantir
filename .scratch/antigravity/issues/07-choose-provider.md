# 07: `isengard run` asks which provider each ticket runs on

**What to build:** The choice of ADR 0012, in a new `engine/src/choice.ts`, `engine/src/cli.ts` and `engine/src/session.ts` (spec, "Choosing"):

- `choice.ts` holds the rules, free of I/O so they can be tested alone: which tickets need a choice; the suggestion; parsing the answer.
  - Needing a choice: the tickets the session will take (after readiness, `maxTickets` and `--max-tickets`), minus tickets resumed after a Question.
  - The suggestion alternates through the listed providers, starting with the provider that the latest ticket in the records did not use (the provider of the most recent run record of a ticket, plans and merges excluded). With no records, it starts with the primary. For one ticket this suggests the provider the last ticket did not use.
  - The answer: an empty line (Enter) accepts what is shown; a ticket's number in the list switches that ticket to the next listed provider, and the list is shown again; anything else is explained and asked again.
- `isengard run [<ticket>] [--provider <name>|alternate]`:
  - With two or more providers, no flag and a terminal on standard input and output: print the quotas (ticket 06) and the tickets needing a choice with the suggestion, and ask. This happens after readiness is worked out and before the session starts (before any live status or record is written).
  - `--provider <name>` puts every ticket on that provider; `--provider alternate` takes the suggestion. A name not in the list is refused with the listed names (exit 2).
  - With no terminal and no flag, and a ticket needing a choice, it exits with code 2 and names `--provider`.
  - With one provider, nothing is asked; `--provider` with its name or `alternate` is accepted.
  - `--dry-run` prints the suggestion and asks nothing.
- `isengard tickets --json` gives the same suggestion, so Palantír never works it out again (ticket 08). Its `schemaVersion` goes to 3, and it gains a top-level `providers` (the listed names, primary first; the one provider when there is no list), and on each ticket a `provider`: for a `ready` ticket, the suggestion from `choice.ts`, in the order `isengard run` would take the ready tickets; for an `answered` ticket, the provider it resumes on (the one that asked, or the primary as above); `null` otherwise. With one provider, every ready or answered ticket shows that one.
- `run()` takes the chosen provider per ticket (a new `RunOptions` field); `runTicket` already takes the ticket's provider (ticket 05), so the implementer, reviewer and their retros all run on it.
- A ticket resumed after a Question is never part of the choice: it takes the provider of its last `asked` run record (`lastAskedRun` in `engine/src/records.ts`), or the primary when that provider is no longer listed; in that case it starts fresh (no resume of the session) and the run record's `startReason` says the asking provider is no longer listed. This holds for resumes from `isengard run`, `isengard answer`, the watch and a merger's Question.
- The planner and the merger use the primary. `isengard watch` uses the primary for new tickets and never asks.
- A run that hits its provider's limit fails as any run does (ticket 02 names the limit); nothing switches provider.
- Run records keep their format: `provider` and `model` already say where a run went.

The usage text in `cli.ts` and the engine README's "Run" and "Watch" sections describe the choice, `--provider` and what the watch does; the README's description of `isengard tickets --json` gains the new fields.

**Blocked by:** 05, 06

**Status:** done

- [x] The suggestion alternates from the provider the latest ticket did not use, and from the primary with no records; a single ticket gets the one the last ticket did not use
- [x] Enter accepts; a ticket's number switches it; anything else is asked again
- [x] With two providers and a terminal, `isengard run` shows the quotas and the suggestion and runs each ticket on the chosen provider
- [x] `--provider <name>` and `--provider alternate` skip the question; an unlisted name is refused with exit 2
- [x] With no terminal, no flag and two providers, it exits with code 2 naming `--provider`, having started nothing
- [x] With one provider nothing is asked
- [x] `isengard tickets --json` (schema 3) carries `providers` and each ready ticket's suggested `provider`, matching what `isengard run` suggests on the same records, and each answered ticket's resume provider
- [x] A resumed ticket keeps the provider that asked; when that provider is no longer listed it starts fresh on the primary and `startReason` says why
- [x] The watch, the planner and the merger use the primary and never ask
- [x] The CLI usage and the engine README describe the choice
- [x] Covered by tests of `choice.ts`, of `run()` with a fake agent (one test per resume case), of `isengard tickets --json` (prior art: `engine/test/tickets.test.ts`), and of the CLI with a fake terminal; `npm run typecheck` and `npm test` pass in `engine/`

## Comments

- "A number changes one ticket" is read as: typing a ticket's number in the list moves it to the next listed provider. With two providers that is the other one. Checked by eye in ticket 09.
- `--dry-run` showing the suggestion without asking is my choice; the spec does not mention it.
- Per `docs/agents/lessons.md`: a test that calls `run()` twice for the same ticket must first delete the ticket's branch locally and on `origin`.
- The `isengard run` argument handling moved into `engine/src/run-command.ts` (`runCommand`) so the CLI can be tested with a fake terminal; `cli.ts` only calls it. A usage error or refusal exits 2 (`RunCommandError`), anything else 1.
- `run()` gained `provider` (the flag), `providerFor` (chosen per ticket id), `terminal` (where to ask) and `requireChoice` (no terminal: refuse). Without them (watch, answer, library callers) tickets go to the primary.
- A resumed ticket's provider comes from the `provider` of its last `asked` run record (`lastAskedRun`, now carrying it, and `Ticket.resume.provider`). A record with no provider resumes on the primary without a stale reason. The same rule covers the merger's and the planner's resumes (`merge.ts`, `plan.ts`).
- The "latest ticket" for the suggestion ignores run records of the roles `planner`, `merger` and `merge`, and of `<feature>/plan` tickets.
- With three or more providers, the suggestion continues round the list from the provider after the last used one, and a number moves a ticket to the next listed provider.
- No real terminal output was available here: the question's wording is checked only with a fake terminal; look at it by eye in ticket 09.
