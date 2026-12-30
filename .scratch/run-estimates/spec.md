# Spec: Estimate time, tokens and risk before a run

**Status:** planned

Source idea [#23](https://github.com/FredericoGon/palantir/issues/23). Follows ADRs 0003, 0005, 0009, 0016 and 0029. Uses the terms Ticket, Feature, Planner, Reviewer, Check, Retro, Run record, Ticket record, Provider, Palantír and Isengard in `CONTEXT.md`.

## Problem Statement

Isengard already saves duration, tokens and outcomes in `.isengard/runs.jsonl`, and Palantír shows them after a run finishes. Before starting a ticket or looking over a planned feature, however, a developer has no idea whether a ticket will take 10 minutes or 30, spend 15k or 100k output tokens, or carry a high chance of reviewer rework or failure.

At the same time, run records are missing a few fields needed for accurate calibration — notably actual `changedLines`, the planner's expected ticket size, configured `effort`, exact resolved model version when reported, and streamed tokens on failed runs.

## Solution

Add a hybrid estimation model that keeps T-shirt sizes (`small`, `medium`, `large`) for display, rework grouping and `small-model` routing, while scaling time and token ranges smoothly along a per-model curve over expected changed lines:

1. **Planner ticket size:** the planner writes `**Size:** <small|medium|large> (~<N> lines)` on every ticket (`small` ≤ 150, `medium` 151–500, `large` > 500, tests included). Bare `Size: small`, `medium` or `large` continues to work.
2. **Richer records:** new ticket records save the parsed `size` and actual `changedLines`; new run records save `effort`, exact resolved model version when available, and any streamed tokens collected before a failure. Records remain append-only; for recent older records lacking `changedLines`, Isengard measures them lazily from Git so estimates work on day one.
3. **Isengard estimator:** `isengard tickets --json` computes per-ticket estimates (for tickets that have a provider) and whole-feature totals from the project's own comparable past runs — matching `(provider, model)` and whether `check` ran — returning `p20–p80` ranges for time, output tokens and total tokens, plus non-environment failure rate and size-bucket reviewer rework rate.
4. **Palantír display:** open ticket cards and feature summaries in Palantír show the T-shirt badge and pre-run estimate ranges, degrading cleanly on projects running an older Isengard.

## User Stories

1. As a developer reviewing open tickets in Palantír, I want to see each ticket's T-shirt size and rough line count alongside estimated time, output tokens and total tokens as ranges, so that I know what to expect before starting it.
2. As a developer comparing two tickets in the same T-shirt size (such as ~250 lines and ~450 lines in `medium`), I want their estimates to scale smoothly with their expected lines instead of showing the exact same flat numbers.
3. As a developer looking at a planned feature in Palantír, I want to see a combined time and token range across its remaining agent tickets (and know how many tickets are included when only some have estimates), so that I can judge the size of the whole feature.
4. As a developer, I want tickets with no assigned or suggested provider (such as blocked tickets) to show no estimate, so that Palantír never displays numbers for a provider that may not run them.
5. As a developer, I want estimates to reflect only comparable runs from the same project — same provider/model and same `check` presence — and show nothing when fewer than 5 comparable runs exist, so that stale pipeline eras or thin data do not mislead me.
6. As a developer, I want to see a ticket's non-environment failure rate (when above 0%) and its size bucket's reviewer rework rate, so that I can spot higher-risk work without quota pauses or setup failures inflating the failure rate.
7. As a developer running `small-ticket-model`, I want `Size: small (~80 lines)` to keep routing the implementer to `small-model`, and `Size: medium` or `Size: large` to keep using the regular model, with no breaking change to existing tickets.
8. As a developer upgrading Isengard in a project that already has run records, I want estimates to work on day one without rewriting `.isengard/runs.jsonl`, while new runs record `size`, `changedLines`, `effort`, resolved model and failed-run tokens for future calibration.
9. As a developer running Palantír across projects on mixed Isengard versions, I want projects on an older Isengard to keep listing tickets normally without estimates.

## Implementation Decisions

### 1. Ticket size format and parsing (`engine/src/tickets.ts`, `engine/roles/planner.md`, `engine/roles/reviewer.md`)

- Define `TicketSizeLabel = "small" | "medium" | "large"` and `TicketSize = { readonly label: TicketSizeLabel; readonly estimatedLines: number | null }`.
- Line thresholds: `small` ≤ 150, `medium` 151–500, `large` > 500 (added + deleted lines across production and test files; `<ticketsDir>/`, `.scratch/`, lockfiles and generated files excluded).
- Add `parseSize(text: string): TicketSize | null` in `engine/src/tickets.ts` reading the `Size` field (case-insensitive):
  - Matches `<small|medium|large>` with optional `(~<N> lines)` / `(<N> lines)` / `~<N> lines` (positive integer `N`), e.g. `Size: medium (~250 lines)` → `{ label: "medium", estimatedLines: 250 }`.
  - Bare `Size: small` / `medium` / `large` → `{ label, estimatedLines: null }`.
  - Number only (e.g. `Size: ~250 lines` or `Size: 120`) → derives `label` from the thresholds above (`≤ 150` → `small`, `151–500` → `medium`, `> 500` → `large`) and sets `estimatedLines`.
  - Unrecognized or missing `Size:` → `null`.
- Update `parseSmall(text: string)` (and `Ticket.small`) so `small` routing continues to match when `parseSize(text)?.label === "small"` (so `Size: small (~80 lines)` and bare `Size: small` both route to `small-model`, while `Size: medium` and `Size: large` do not). Add `size?: TicketSize` on `Ticket` in `engine/src/tickets.ts`.
- Update `engine/roles/planner.md` step 3: write `**Size:** <small|medium|large> (~<N> lines)` right after `**Status:**` on every ticket (rounded to the nearest 50 lines, or nearest 10 for small tickets), using the `150 / 500` thresholds. Keep `large` purely descriptive — do not instruct the planner to force-split tickets over 500 lines. Leave the line out only when genuinely unsure.
- Update `engine/roles/reviewer.md` under "Reviewing a plan" so it accepts `**Size:** <small|medium|large> (~<N> lines)` (and bare `**Size:** small|medium|large`).

### 2. Record schema additions (`engine/src/records.ts`, `engine/src/session.ts`, `engine/src/merge.ts`, `engine/src/adapters/fix-run.ts`, `engine/src/agents.ts`)

- Bump `RECORD_SCHEMA_VERSION` from `11` to `12` in `engine/src/records.ts`. Existing records (schema 1–11) remain readable without migration (ADR 0005).
- On `TicketRecord`:
  - `size?: TicketSize` — parsed from the ticket when the pipeline starts (omitted when the ticket has no `Size:` line or for plan/merge/fix records where absent).
  - `changedLines?: number` — total added + deleted lines across the commits produced by the ticket's pipeline, excluding `<ticketsDir>/`, `.scratch/`, lockfiles (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lockb`, `bun.lock`), and binary/generated diff entries. Computed once when a `run` / `watch` / `answer` ticket pipeline ends with commits.
- On `RunRecord`:
  - `effort?: string` — the resolved effort passed to the provider when configured (e.g. `"medium"`, `"high"`), omitted when unset.
  - `resolvedModel?: string` — the exact model identifier reported by the provider stream/result when available and different from (or more specific than) `model` (for example Claude Code's result/init message model string); omitted when unavailable. Do not block on providers that do not report one.
- **Failed-run tokens:** in `engine/src/session.ts` (and `engine/src/merge.ts` / `engine/src/adapters/fix-run.ts`), ensure `runTokens` captures `tokens()` from `withRunTotals` in the `catch` / `finally` path before falling back to `UNKNOWN_TOKENS`, so runs that streamed usage before throwing or aborting record their real tokens instead of all nulls. Also verify `withRunTotals` in `engine/src/agents.ts` captures usage from assistant/result events as they stream, not only on normal exit.

### 3. Measuring `changedLines` (`engine/src/adapters/changed-lines.ts`)

- Export pure diff-stat parsing (excluding `<ticketsDir>/`, `.scratch/`, and lockfiles) and a Git adapter:
  - `countChangedLinesForCommits(cwd: string, commits: readonly string[], ticketsDir: string): number | null` — used when writing a new `TicketRecord` and for lazy backfill.
  - `batchChangedLines(cwd: string, commitLists: ReadonlyMap<string, readonly string[]>, ticketsDir: string): Map<string, number>` — measures missing `changedLines` for recent older `TicketRecord`s in as few Git invocations as possible (one batched `git show --numstat --format=%H <shas...>` call across all unique commit SHAs in the recent window, then summing per ticket). Missing or garbage-collected commits are skipped quietly and never fail `isengard tickets`.

### 4. Estimation engine (`engine/src/core/estimate.ts`)

Keep all math pure and deterministic (zero I/O in `core/estimate.ts`).

- **Comparable past ticket records** for a target `(provider, model, hasCheck)`:
  - Read from the project's own `.isengard/runs.jsonl` only (pair each `TicketRecord` with its session's `RunRecord`s by `(session, ticket)`).
  - Include only ticket pipelines (`startedBy` in `"run" | "watch" | "answer"` or legacy `undefined`; exclude `plan`, `merge`, `fix`).
  - Match the ticket's implementer `(provider, model)` — where the target ticket's expected implementer model is resolved with `modelForRole` (so `Size: small` on Claude Code resolves to `haiku` unless overridden in config, and non-small resolves to `opus` / configured model).
  - Match `check` presence: `hasCheck = config.check.length > 0` matches past ticket records with `check !== undefined` (and `hasCheck = false` matches records with `check === undefined`).
  - Cap to the **50 most recent** matching ticket records per `(provider, model, hasCheck)`.
- **Whole-ticket metrics** for each finished comparable ticket (`outcome` in `"done" | "ready-for-human"`, with valid timestamps and at least one implementer run):
  - `durationMin`: `(endedAt - startedAt) / 60_000` (from the `TicketRecord`).
  - `outputTokens`: sum of `output` across all `RunRecord`s and their `retro.tokens` in that `(session, ticket)` (skip record for this metric if `≤ 0`).
  - `totalTokens`: sum of `input + output + cacheRead + cacheWrite` across all `RunRecord`s and their `retro.tokens` (skip record for this metric if `≤ 0`).
  - `changedLines`: `record.changedLines` if saved, else the lazily measured Git value.
  - `reworked`: `true` if any `reviewer` run in that `(session, ticket)` ended with `outcome === "committed"`.
- **Sample thresholds and prediction (`Range = { low: number; median: number; high: number }`):**
  - Constants: `MIN_RUNS_FOR_ESTIMATE = 5`, `MIN_RUNS_FOR_CURVE = 8`, `RECENT_WINDOW = 50`, `DEFAULT_BUCKET_LINES = { small: 75, medium: 300, large: 800 }`.
  - If the ticket has no provider (`provider === null`) → return `null`.
  - If fewer than `5` comparable finished runs exist → return `null`.
  - Determine target line count `L`:
    - `ticket.size.estimatedLines` when present and `> 0`;
    - else if `ticket.size` has a label, the median `changedLines` of comparable runs in that label's line range (`≤ 150`, `151–500`, `> 500`) when at least 3 exist, otherwise `DEFAULT_BUCKET_LINES[label]`;
    - else `null` (ticket has no `Size:` line).
  - **Curve mode** (`L !== null` and at least `8` comparable runs have both `changedLines > 0` and positive target metric `y`, with non-zero variance in `ln(changedLines)`):
    - Fit ordinary least squares in log-log space: $\ln y = \alpha + \beta \ln x$.
    - Clamp input `L` to `[10, Math.max(5000, maxObservedLines)]` to prevent wild extrapolation.
    - Center: $\hat{y}(L) = \exp(\alpha + \beta \ln L)$.
    - Residual ratios: $r_i = y_i / \exp(\alpha + \beta \ln x_i)$; take `p20` and `p80` (linear interpolation) of `r_i`.
    - Range: `{ low: p20(r) * ŷ(L), median: ŷ(L), high: p80(r) * ŷ(L) }` (ensure `low <= median <= high`).
  - **Model-level fallback** (`5–7` runs, or `L === null`, or degenerate `changedLines`):
    - Return `{ low: p20(y), median: p50(y), high: p80(y) }` across comparable runs.
- **Risk rates:**
  - `failureRate`: over all comparable run-started ticket records (finished + unsuccessful, capped to recent 50) **excluding** external/environment stops — specifically excluding `outcome === "paused"`, `outcome === "asked"`, and `failure.kind` in `"limit-reached" | "did-not-start" | "stopped"`. Numerator is records with `outcome` in `"failed" | "check-failed" | "blocked" | "no-commits"`. Return a ratio in `[0, 1]` (or `null` if denominator `< 5`).
  - `reworkRate`: over comparable finished runs that had a reviewer run, scoped to the ticket's T-shirt bucket (`≤ 150`, `151–500`, `> 500`) when `ticket.size` is set and that bucket has `≥ 5` runs, otherwise across all comparable finished runs on that model. Return a ratio in `[0, 1]` (or `null` if denominator `< 5`).
- **Whole-feature total (`combineFeatureEstimates`):**
  - Remaining agent tickets in a feature: tickets whose `state` is one of `"ready" | "blocked" | "paused" | "waiting-for-answer" | "answered" | "branch-kept" | "skipped"`.
  - Collect those with a non-null `estimate`. If `estimatedCount === 0`, feature `estimate` is `null`.
  - For each metric (`durationMin`, `outputTokens`, `totalTokens`):
    - `median = Σ median_i`
    - `low = Math.max(0, median - Math.sqrt(Σ (median_i - low_i)^2))`
    - `high = median + Math.sqrt(Σ (high_i - median_i)^2)`
  - Include `estimatedCount` and `totalCount` (total remaining agent tickets in the feature).

### 5. `isengard tickets --json` output (`engine/src/overview.ts`)

- Bump `TICKETS_SCHEMA_VERSION` from `9` to `10`.
- Add on `TicketEntry`:
  - `size: TicketSize | null`
  - `estimate: TicketEstimate | null` — `{ provider, model, method: "curve" | "model", sampleSize, durationMin: Range, outputTokens: Range | null, totalTokens: Range | null, failureRate: number | null, reworkRate: number | null }`.
  - Only compute an estimate for open agent tickets (`state` in `"ready" | "paused" | "answered" | "waiting-for-answer" | "branch-kept" | "skipped"`) that have `provider !== null` (tickets with `provider === null`, including `blocked`, `done`, `awaiting-review`, `check-failed`, and `not-for-agent`, get `estimate: null`).
- Add on `FeatureEntry`:
  - `estimate: FeatureEstimate | null` — `{ estimatedCount, totalCount, durationMin: Range, outputTokens: Range | null, totalTokens: Range | null }`.
- Leave `formatTickets` (terminal text output) unchanged in v1.

### 6. Palantír pass-through and UI (`server.mjs`, `index.html`)

- `server.mjs`:
  - When `list.schemaVersion >= 10`, pass `size` and `estimate` through `mergeTicket` and `estimate` on each feature object in `GET /tickets` (with defensive shape checks, returning `null` for schema `< 10` or malformed entries).
- `index.html`:
  - **Ticket card (`listedTicketHtml`):** on open agent tickets (when not currently running and `t.state` is not `done`, `awaiting-review`, `check-failed`, or `not-for-agent`):
    - When `t.size` is present, show a compact T-shirt badge (`Small`, `Medium`, or `Large`, plus `~N lines` when `estimatedLines` is set).
    - When `t.estimate` is present, show a compact estimate line underneath the header/status with: time range (e.g. `13–20 min`), output tokens range (e.g. `18–27k out`), total tokens range (e.g. `4.8–9.3M total`), rework rate when non-null (e.g. `~35% rework`), and failure rate only when `> 0` (e.g. `~7% fail`), plus a subtle tooltip (`title`) naming the provider, model and sample size (`based on 40 runs on codex / gpt-6.2-sol`).
  - **Feature summary (`ticketListHtml`)** (replaced by `.scratch/estimate-follow-ups/spec.md`: the title shows no estimate)**:** when `f.estimate` is present, show the combined range next to the feature's progress text (or as a compact summary line inside `<details class="feature">` right under `<summary>`): time range, output tokens range, total tokens range, and `(${estimatedCount} of ${totalCount} tickets)` whenever `estimatedCount < totalCount`.
  - Projects running Isengard with `listVersion < 10` render identically to today.

### 7. Documentation (`engine/README.md`)

- Document the extended `**Size:** <small|medium|large> (~<N> lines)` format alongside the existing `small-ticket-model` rule, the new record fields (`size`, `changedLines`, `effort`, `resolvedModel`), and the `size` / `estimate` fields in `isengard tickets --json`.

## Testing Decisions

- **Ticket size parsing (`engine/test/`):** unit tests for `parseSize` and `parseSmall` covering `Size: small (~80 lines)`, `Size: medium (~250 lines)`, `Size: large (~750 lines)`, bare `small` / `medium` / `large`, number-only `~120 lines` / `~400 lines`, mismatched `small (~300 lines)` (keeps `small` label for routing, `300` for estimation), case insensitivity, bold markdown variants, invalid text, and missing field.
- **Record capture (`engine/test/`):**
  - Session / merge / fix tests with a fake agent verifying `TicketRecord` writes `size` and `changedLines` (excluding `.scratch/` and `package-lock.json`), `RunRecord` writes `effort` and `resolvedModel` when present, and a failing run that streamed usage records its tokens instead of `UNKNOWN_TOKENS`.
  - Real temporary Git repo test for `batchChangedLines` covering multiple commits, excluded paths, and missing/unreachable commit SHAs.
- **Pure estimator (`engine/test/`):** unit tests for `core/estimate.ts` with deterministic fixtures modelled on real post-check runs:
  - `< 5` runs → `null`; `5–7` runs → `method: "model"`; `≥ 8` runs → `method: "curve"` with `~250` lines vs `~450` lines in `medium` producing distinct, monotonically ordered ranges.
  - `provider: null` → `null`.
  - Check-era separation: pre-check records are excluded when `config.check` is set, and vice versa.
  - Recent window cap (50 runs) drops older runs.
  - Failure rate excludes `paused`, `asked`, `limit-reached`, `did-not-start`, and `stopped`, and includes `failed`, `check-failed`, `blocked`, and `no-commits`.
  - Rework rate scopes to the ticket's T-shirt bucket when `≥ 5` runs exist in that bucket, and falls back to the model otherwise.
  - Feature total quadrature math and partial `(estimatedCount of totalCount)` counts.
- **`isengard tickets --json` integration (`engine/test/`):** end-to-end test in a temporary Git repo with both legacy (schema 11, no `changedLines`) and new (schema 12) records verifying day-1 lazy backfill, `schemaVersion: 10`, `blocked` tickets getting `estimate: null`, and feature partial totals.
- **Palantír server & UI (`test/`):**
  - `server.mjs` tests verifying `GET /tickets` passes through `size` and `estimate` on schema 10 and returns `null` on schema 9.
  - `index.html` rendering tests verifying the T-shirt badge, estimate line, failure rate hidden at `0%`, partial `(N of M tickets)` feature total, and clean omission on older Isengard schemas.
- **By eye (human check before release):** open Palantír against this repo's real `.isengard/runs.jsonl`, inspect open ticket cards and a feature summary across models, and verify after 1–2 planned features that the planner writes `Size: <label> (~<N> lines)` cleanly.

## Out of Scope

- Dollar cost estimates or model price tables (left for a follow-up if needed).
- Estimating planner runs (`<feature>/plan`) before clicking Plan.
- Showing estimates in Palantír's Run confirmation modal or updating them when switching providers in the modal. (Now planned in `.scratch/estimate-follow-ups/spec.md`.)
- Printing estimates in terminal `isengard run`, `isengard run --dry-run`, or `isengard tickets` text output, or adding an `isengard estimate` CLI command.
- Pooling run records across multiple projects.
- Automatically switching the regression fit from `changedLines` to `estimatedLines`.
- Instructing the planner to split tickets above 500 lines.

## Release and Upgrades

- Ships in the next minor version of Isengard (schema bumps on `runs.jsonl` to 12 and `isengard tickets --json` to 10).
- Fully backwards-compatible: existing `.isengard/runs.jsonl` files work without migration, existing tickets without `Size:` or with bare `Size: small` keep working, and Palantír works with both older and newer Isengard versions.
- Projects get pre-run estimates once they upgrade Isengard and have at least 5 comparable runs on the ticket's provider/model; new plans begin emitting `Size: <label> (~<N> lines)` immediately after upgrading.

## Questions

### Question 1

**What** — What rule should Isengard use to identify generated text files when it records `changedLines` and when it measures the same field from historical commits? If ADR 0029 defines the rule, provide that ADR on the planning base.

**Why** — The spec excludes generated files from the planner's size and from saved `changedLines`. In a temporary repo, `git check-attr` distinguished generated and ordinary text, and the specified `git show --numstat` gave both the same counts with no generated marker. I found no generated-file convention in the repository guidance or existing Isengard code, and the planning base contains ADRs through 0028. The rule has to work on the commit being measured so that new records and legacy backfill use comparable counts. Once records are appended, a different rule would leave a mixture of measurements that calibration cannot distinguish.

**Options**

- **Recommended** — Exclude files explicitly marked generated in the measured revision (for example, with the Git attribute `linguist-generated`), along with the specified path and binary exclusions. This keeps the project's declaration reproducible for historical commits, and requires defining how the declaration is read within the Git batching constraint.
- Supply a fixed list of generated path patterns for v1. This keeps the batch parser simple, with coverage limited to the agreed patterns.
- Count generated text in v1 and exclude only the named paths and binary entries. This keeps Git measurement simple, with generated text potentially dominating the line count and size bucket.

**Answer** (2026-12-30):

Yes, your suggestion is good, go with it
