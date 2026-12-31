# Pre-run estimates come from a per-model curve over changed lines

Before starting a ticket or reviewing a planned feature, a developer wants to know roughly how long it will take, how many tokens it will use, and how likely it is to fail or need reviewer rework. Run records already capture duration, tokens and outcomes afterwards, so estimates should come from a project's own history rather than fixed guesses.

Isengard computes pre-run estimates per `(provider, model)` from the project's recent comparable ticket records and exposes them in `isengard tickets --json`, keeping Palantír thin (ADR 0005, ADR 0009).

**Tickets pair a T-shirt label with a rough line count.** The planner writes `Size: <small|medium|large> (~<N> lines)` (`small` ≤ 150, `medium` 151–500, `large` > 500, tests included). The T-shirt label stays for display, rework grouping and `small-model` routing; the line count feeds a per-model log-linear curve (`a * lines^b`) fitted to past runs' actual `changedLines`, with `p20–p80` of historical residuals as the range. Bare `Size: small`, `medium` or `large` still works by falling back to that bucket's median lines.

**No provider, no estimate.** Time and tokens differ sharply between providers and models, so only tickets that already have a provider (suggested or resumed) receive an estimate. Whole-feature totals sum medians and combine spreads in quadrature across estimated remaining agent tickets, labelled with how many tickets are covered when some have no estimate.

**One estimate per provider where the developer chooses.** Palantír's Run dialog offers a choice of provider, so Isengard also lists an estimate for each configured provider, and the dialog shows the one for the current choice. Each number is labelled with its provider, so it doesn't mislead the way a guessed provider would. Palantír shows estimates on the ticket and in that dialog, not in a feature's title.

**Show how often and how much the reviewer changes.** The ticket card and the Run dialog show the reviewer rework rate and, when there is enough history, the typical reviewer correction size. Use the same group of comparable tickets for both. Take the median across tickets in that group with at least one reviewer commit and a complete line count, with a minimum of five measured tickets. This gives each corrected ticket equal weight and keeps unusually large corrections from dominating the estimate. Count additions plus deletions across unique reviewer commits using the existing changed-line exclusions. A missing commit makes the ticket's size unknown. If too few corrections can be measured in the group used for the rate, show the rate alone so the two figures never describe different groups.

**Same project and matching pipeline shape.** Comparable runs come from the same project's `.isengard/runs.jsonl`, matching `(provider, model)` and whether `check` ran, capped to a recent window. Records stay append-only (ADR 0005): new runs save `size`, `changedLines`, `effort` and streamed tokens on failed runs, while recent older records lacking `changedLines` are measured lazily from Git on read so estimates work on day one.

## Considered options

- **Flat T-shirt buckets only**: rejected because a 250-line ticket and a 450-line ticket in `medium` would always show the exact same range, 1,000+ line tickets would not scale, and every new model would need enough runs in every bucket before showing size-adjusted numbers.
- **A formula on ticket text length (characters or words)**: rejected because real runs in this repo showed ticket text length is too weak ($R^2 \le 0.29$) and cannot tell `medium` from `large`, whereas `changedLines` drives output tokens strongly ($R^2 = 0.73\text{–}0.84$).
- **Estimating tickets without a provider using the primary provider**: rejected because showing numbers for a provider that may not run the ticket misleads.
- **Pooling run records across projects**: rejected because each project's `check` runtime and codebase complexity shift both time and token baselines.
- **Backfilling old lines in `runs.jsonl`**: rejected because records are append-only (ADR 0005).
- **Including dollar costs in v1**: rejected because model prices change and token/time ranges plus quota already cover subscription-based runs.
