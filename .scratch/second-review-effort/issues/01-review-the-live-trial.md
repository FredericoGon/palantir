# 01: Review the results of the five-PR trial

**Blocked by:** None

**Status:** done

The [#315 spec](../spec.md) is implemented in `/review-ticket` for `/goodnight`. The remaining work is to assess the next five eligible pull requests that `/goodnight` reviews during normal work. They can come from several sessions. The trial does not open pull requests of its own.

- [x] Record five distinct eligible PRs in the trial ledger.
- [x] Read the five-PR checkpoint in the `/goodnight` report. Check how often the lower-effort review needed a deeper pass, what it missed, and whether comparable quota readings suggest savings.
- [x] Decide whether to keep, narrow, or drop the lower-effort rules and record the decision here.

## Comments

Decision, 2027-01-01: **keep** the lower-effort rules, for small, low-risk changes only. Changes to merge rules, access, permissions, stored data or shared behavior still start deeper.

- Five distinct pull requests were reviewed at lower effort. None needed a deeper pass, and no missed problem is known.
- One review raised a false alarm, rejected after checking it against the ticket and spec.
- Quota savings are unproven. Two reviews used 1 to 3 points of a limit, three had no comparable reading, and no change was reviewed at both levels.
- During the same period, a deeper review of an access change found a real problem that the lower-effort rules would not have been used for.

The rules are now permanent in `/review-ticket`, and the trial ledger is no longer used.
