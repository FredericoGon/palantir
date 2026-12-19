# 09: Read a pull request's review comments through `gh`

**What to build:** `Publisher.readReviewComments(pullRequest)` in `engine/src/publisher.ts`, through `gh api graphql`, returning the input type that ticket 07 defined in `engine/src/core/`. See the spec's "Reading the comments" (the first bullet).

- It returns the signed-in account, the review threads (`id`, `path`, `line`, `originalLine`, `subjectType`, `isResolved`, `isOutdated`, and their comments), the reviews (`id`, `body`, `state`, `submittedAt`) and the plain comments. Every item carries its author, `url`, `createdAt` and `viewerDidAuthor`; thread comments carry their review's id and state (ticket 07's `PENDING` rule needs it) and their diff hunk.
- A thread on a whole file (`subjectType: FILE`) is returned with no line: GitHub gives `line` and `originalLine` as 1, which would point the fixer at the wrong place.
- Every list is read to its last page, including the comments inside a thread.
- It sends the queries saved in `engine/test/fixtures/review-comments/` by ticket 08, in the same shape. The page size can be set (for tests); the default is GitHub's largest.
- A failing `gh` call rejects with `gh`'s message (as `reasonOf` does for the other methods).
- The fake publisher used by the engine tests gains `readReviewComments`.

**Blocked by:** 07, 08

**Status:** done

- [x] `readReviewComments` returns ticket 07's type, with every field above, through `gh api graphql`
- [x] Every list, and the comments inside each thread, is read to its last page
- [x] A comment on a whole file has no line in what the reader returns, and `chooseComments` sends it with its path and `line: null`
- [x] A `gh` failure rejects with `gh`'s own message
- [x] The queries match those in `engine/test/fixtures/review-comments/`
- [x] Tests feed the saved responses, with more than one page, to the reader through a fake `gh` (for example a script on `PATH` that answers by query and cursor) and check the full result, including a thread whose comments span pages and the comment on a whole file; an item by another author is tested with a changed copy of a response, since the fixtures hold only the account's own; a test checks a failing `gh`

## Comments

- Decision: if the fixtures show that ticket 07's input type needs a change (a field named differently, a missing value), adjust the type and ticket 07's function here, keeping its tests passing.

- Ticket 07's `ThreadComment` gained `diffHunk`, which ticket 10's prompt needs. A whole-file thread gets `line: null` and `originalLine: null` in the reader, and `chooseComments` already sends `line: null`.
- The reader passes `owner` and `name` as `{owner}` and `{repo}` through `-F`, which `gh api` fills in from the repository. Checked with the real `gh` against ticket 08's test pull request.
- GitHub returns an empty last page after a page that ends on the account's unsubmitted review. It lists that review first, so only a page size of 1 loses reviews.
