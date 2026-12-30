# 02: Record the ticket size at pipeline start

**What to build:** Bump `RECORD_SCHEMA_VERSION` in `engine/src/records.ts` from 11 to 12 and add `size?: TicketSize` to `TicketRecord`. In the ticket pipeline in `engine/src/session.ts`, carry the parsed size from the ticket at pipeline start into its final record for `run`, `watch` and ticket `answer`. Omit the field for a missing or invalid size and for plan, merge or fix records without a size. Preserve append-only `.isengard/runs.jsonl` and readability of schemas 1–11, per ADR 0005. Update expectations that refer to the current record schema and keep intentional legacy fixtures at their original versions. Covers the size and schema part of story 8.

**Blocked by:** 01

**Status:** done

- [x] New ticket records include the original parsed label and line count, including null for a bare label, even if an agent edits the ticket later in the session.
- [x] An absent size produces no field, and recording a new session appends to existing records.
- [x] Engine tests exercise the normal ticket pipeline with a fake agent for present and absent sizes, and exercise reading existing schema 11 records without rewriting them.

## Comments

The shared pipeline records the size from the parsed ticket it receives at startup. The watch test gets its size from the remote checkout, and the answer test compares the record file before and after the resumed session.
