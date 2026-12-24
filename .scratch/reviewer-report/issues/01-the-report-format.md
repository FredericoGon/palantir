# 01: The reviewer's report: read it, check it, write its first line and its Markdown

**What to build:** a new pure module, `engine/src/core/review-report.ts`, that does everything with the reviewer's report that needs no git and no agent. It follows `engine/src/core/fix-report.ts` in shape and style. See the spec's "The report's format" and ADR 0025. Nothing calls it yet: ticket 02 wires it in.

- **Parse** the last `<review-report>` tag in the reviewer's reply. Its JSON is:

  ```
  {
    "verdict": "ready" | "look-first",
    "reason": "one sentence; required for look-first",
    "requirements": [
      { "criterion": 1, "text": "short wording", "checked": true, "how": "ran it, the folder has the right permissions" }
    ],
    "triedOn": "a throwaway project, not real data",
    "fixed": ["one missing test"],
    "privateDetails": "none" | "settled"
  }
  ```

  Like `parseFixReport`, it returns what it could read and why the rest could not be read (no tag, JSON that does not parse, not an object). An invalid requirement entry is left out, so it counts as missing.
- **Count the checklist** of a ticket's text: every `- [ ]` and `- [x]` item, ticked or not, numbered from 1 in order. (Isengard runs this on the ticket file as it is on the branch; ticket 02 reads that file.)
- **Say what is missing**: the criterion numbers the report has no valid entry for, and the other gaps that make it incomplete (no verdict, `look-first` with no reason, no `triedOn`, no `privateDetails`, a `fixed` that is not a list). For a ticket with no checklist, at least one requirement entry is needed, and the `criterion` numbers are then the reviewer's own list.
- **Combine** two replies' entries (the first try and the second, ticket 03): entries of the second try fill and replace those of the first, by criterion number.
- **Write the request for a second try**, like `reportRequest`: it says what is missing and asks for the whole report again in a `<review-report>` tag, without changing any files.
- **Work out the first line.** Isengard never makes it better than the reviewer's:
  1. the project's check failed: "Look at this first: the project's check failed";
  2. the ticket is `ready-for-human`: "Look at this first", with the reviewer's reason, or "a check is left for you" if it gave none;
  3. a criterion was not checked: "Look at this first", with the reviewer's reason, or the number of unchecked criteria if it gave none;
  4. otherwise what the reviewer said ("Ready for you", or "Look at this first" with its reason).

  It also returns the verdict and reason it settled on (`ready` or `look-first`), which ticket 05 records.
- **Write the Markdown** as in the spec's example: the first line in bold, `**Requirements**` with one line per entry (✅ checked, ⚠️ not checked, with *how* in italics), `**Tried on:**`, `**Fixed by the reviewer:**` (the list joined, or "nothing" when empty), `**Private details:**` ("none found", or "settled with the developer" for `settled`, never more), then the last line `*Written by the reviewer at `<short hash>`.*`. When later commits are given (short hash and subject each), add a line after it listing them and saying they came after the review.
- **The "no report" text**: "**The reviewer gave no report.** Nothing below says what was checked." as an exported constant.
- **Make every text from the report safe**: put on one line, shortened to 300 characters, and made inert: `@mentions`, issue and pull request references (`#12`, `owner/repo#12`, closing keywords before them), links (Markdown links and bare URLs) and HTML (including `<!-- … -->`, so a report can't imitate Isengard's marker in `core/pull-request-marker.ts`). It must not notify anybody, close an issue or render a link. Choose one way (such as a zero-width character, or code spans) and use it everywhere; commit subjects in the later-commits line go through the same treatment.

The module is pure: no `node:fs`, no git, no `child_process`. ESLint applies `prefer-nullish-coalescing` and the other strict rules to new files in `engine/src/core/` (see `docs/agents/lessons.md`).

Covers stories 1 to 6 and 12 (the rules and the text), in part 4, 9, 11, 13 and 14 (the pieces later tickets use).

**Blocked by:** None (can start immediately)

**Status:** done

- [x] `parseReviewReport` (or a similar name) reads the last `<review-report>` tag and reports no tag, broken JSON and a non-object as problems
- [x] The checklist counter counts ticked and unticked items of a ticket's text in order, and returns 0 for a ticket without a checklist
- [x] A report missing a criterion, or with no entry for a ticket without a checklist, is incomplete, and the missing criterion numbers are named
- [x] A `look-first` verdict without a reason, and a report without `triedOn` or `privateDetails`, are incomplete
- [x] Entries of a second reply fill and replace those of the first by criterion number
- [x] The request for a second try names what is missing and asks for the whole report in a `<review-report>` tag with no file changes
- [x] Each of the four first-line rules gives the spec's wording, in that order of precedence, and a `ready` verdict with an unchecked criterion never yields "Ready for you"
- [x] The Markdown matches the spec's example layout, with the commit line last and an optional later-commits line after it
- [x] Texts are put on one line and cut to 300 characters; mentions, issue references, closing keywords, links, bare URLs, HTML and HTML comments come out inert
- [x] `engine/test/core-review-report.test.ts`, modelled on `engine/test/core-fix-report.test.ts`, covers parsing, a missing criterion, no checklist, broken JSON, each first-line rule, shortening and each inert case; `npm run check` passes in `engine/`

## Comments

- Decision: the checklist counter lives in this pure module and takes the ticket's text, so ticket 02 only reads the file from the branch.
- Decision: which other fields make a report incomplete (verdict, reason for `look-first`, `triedOn`, `privateDetails`) is not spelled out in the spec beyond the criteria; these are the fields the Markdown cannot do without. `fixed` may be an empty list.
- Decision: the wording for `privateDetails: "settled"` is "settled with the developer", following the spec's "the report says only that it was settled with the developer".
- Markdown uses code spans for text that could render as syntax, including GitHub's `GH-12` references. A quoted HTML comment with spaces crosses code spans so it cannot match the Isengard marker in raw Markdown. The first-line result also carries the shortened reason as plain text for the ticket record.
- When a criterion has multiple valid entries, the last entry wins. Parsed and merged requirements are returned in criterion order.
