# Spec: Palantír's ticket line says how many times the ticket ran, not "attempts"

**Status:** planned

A small fix found in the check-gate trial (ADR 0016). It uses the terms Check, Check fix-up, Ticket record and Pipeline in `CONTEXT.md`. It is also the "one real ticket through the check" of `.scratch/check-gate/issues/12-one-real-ticket-with-the-check.md`: this repo's `check` runs on it.

## Problem Statement

Each ticket in Palantír ends its first line with `<outcome> · <n> attempt(s)`. The number is how many times the ticket's pipeline ended, counted from its ticket records (`attempts` in `server.mjs`'s `buildTickets`). Since the check gate, a ticket record also has check attempts: a ticket whose check failed and was fixed reads `done · 1 attempt` next to `check: fixed`, although its check ran twice. The two meanings of "attempt" make the line look wrong.

## Solution

The ticket line says how many times the ticket ran instead: `done · ran once`, `check failed · ran 2 times`. Nothing else changes: the server's `attempts` field keeps its name and meaning, and the check marker stays as it is.

## Decisions

- Only the words on the page change. `server.mjs`, `/state`, `/tickets` and the records are untouched, so no test or consumer of `attempts` changes.
- The wording is `ran once` for 1 and `ran <n> times` for any other count. A ticket still in progress keeps `in progress` before it, as now.
- The demo data (`?demo=1`) needs no change, since it already sets `attempts`.

## Out of Scope

- Showing the number of check attempts. `check: fixed` already means two, and the server keeps exposing only the check's outcome.
