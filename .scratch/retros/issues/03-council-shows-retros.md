# 03: Palantír shows each run's retro (Council)

**What to build:** Palantír reads version 3 run records. `/state` gains each run's retro (outcome, reason, tokens, commits and finding summaries). Council shows it under each run: its outcome, its tokens and its findings' summaries marked by kind. A ticket's totals stay the work's tokens, with retro tokens shown beside them. Version 1 and 2 records read as before, with no retro. Each retro writes its own Sandcastle log, named after its run with `-retro` added (for example `sandcastle-<feature>-<NN>-<slug>-implementer-<feature>-<NN>-retro.log`); Palantír attaches that log to its run, so the run's latest actions include the retro's, and never shows it as a run of its own. Demo mode fakes retros with each outcome and findings of each kind.

**Blocked by:** 01, 02

**Status:** done

**Fixtures:** copied from a real 0.3.0-engine run into `test/fixtures/retros/` by a human before this ticket runs. Use them; don't hand-make records or inbox files.

- [x] `/state` returns each run's retro from version 3 records
- [x] Council shows each run's retro outcome, tokens and finding summaries, and a ticket's retro tokens beside its work tokens
- [x] A retro's `-retro` log is attached to its run and never shown as a separate run (today it appears as an extra run with role `agent` and no ticket)
- [x] Version 1 and 2 records show exactly as before
- [x] Demo mode fakes retros of each outcome and findings of each kind
- [x] Tested through `/state` with records copied from a real version 3 run, not hand-made ones
- [x] Checked by eye against a real project's records (Palantír with `PORT=4399`)

## Comments

The by-eye check in a browser was not done here. `/state` was checked with `PORT=4399` against the real fixtures, but the page itself, including demo mode, still needs a human look.

Checked by eye on 2026-12-08, merged with ticket 04, against real records on `PORT=4399`. Council shows each run's retro, including a real role lesson, and "+ N tokens in retros" beside each ticket's work tokens. No retro log shows as a run of its own. Demo mode shows retros of each outcome.
