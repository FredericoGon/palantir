# 01: Parse ticket sizes and preserve small-model routing

**What to build:** In `engine/src/tickets.ts`, add `TicketSizeLabel = "small" | "medium" | "large"`, `TicketSize` with readonly `label` and `estimatedLines: number | null`, and `parseSize(text): TicketSize | null` using the existing case-insensitive Markdown field reader. Accept a bare label, a label followed by `(~N lines)`, `(N lines)` or `~N lines`, and a positive integer alone or in the line-count form (for example `120` or `~250 lines`). Bare labels have a null line count. Number-only values derive the label at ≤150, 151–500 and >500 lines. An explicit label governs routing even if its line count is outside its range. Invalid or missing fields return null. Attach parsed `size?: TicketSize` when listing tickets and derive `parseSmall` and `Ticket.small` from the label. Keep the existing model-selection and continuation paths using that flag.

Update step 3 in `engine/roles/planner.md` and “Reviewing a plan” in `engine/roles/reviewer.md`. The Planner puts `**Size:** <small|medium|large> (~<N> lines)` immediately after `**Status:**` unless genuinely unsure. Count additions plus deletions including tests, excluding the configured tickets directory, `.scratch/`, lockfiles and generated files. Round small tickets to the nearest 10 lines and others to the nearest 50. Large is descriptive and carries no requirement to split. The Reviewer accepts the extended form and all three bare labels. Covers the ticket-size part of story 1 and story 7.

**Blocked by:** None

**Status:** done

- [x] Extended and legacy sizes parse as specified, and the same explicit label drives both `parseSmall` and model selection. A number-only size derives the label at both thresholds.
- [x] The Planner and Reviewer role files describe the agreed format and treatment of large and uncertain tickets. The Planner chooses the label from the unrounded count and writes a positive rounded count, including for changes under 5 lines.
- [x] Engine tests cover all three extended and bare labels, both number-only examples `~120 lines` and `~400 lines`, plain integers, threshold boundaries, `small (~300 lines)`, casing, bold Markdown variants, invalid and missing fields, and continued small-model routing through the existing ticket-size and resume tests.

## Comments

- In `engine/roles/planner.md`, the exclusion wording says "excluding the configured tickets directory, any scratch directory, lockfiles and generated files" instead of naming `.scratch/` literally, because `engine/test/tickets-dir-commands.test.ts` asserts that prompts for projects using a custom `ticketsDir` never contain the literal string `.scratch`.
