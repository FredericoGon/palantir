# 08: Capture real `gh` review-comment responses as fixtures

**What to build:** real responses of `gh api graphql` for a pull request's review comments, saved as test fixtures for the reader in ticket 09. See the spec's "Testing Decisions" (**`gh` output**) and "Reading the comments". Needs a human: an agent in a sandbox has no GitHub credentials.

On a test pull request in this repo, closed afterwards without merging, have:

- a comment on a whole file, and line threads by the signed-in account: one unresolved, one outdated (on a line changed by a later commit), one resolved, and one with a reply by the account;
- a review summary, an approve or comment review with an empty body, and a review left `PENDING` (not submitted) with a line comment;
- a plain comment by the account, and one holding `<!-- isengard -->`.

Write the GraphQL queries `readReviewComments` will use, and run them with `gh api graphql`. Together they ask for, per the spec: the viewer's login; the pull request's review threads (`id`, `path`, `line`, `originalLine`, `subjectType`, `isResolved`, `isOutdated`, and their comments, each with its review's `id` and `state`, and its `diffHunk`); the reviews (`id`, `body`, `state`, `submittedAt`); and the plain comments. Every comment, review and thread comment asks for its author's login, `url`, `createdAt` and `viewerDidAuthor`. Every list is paged with `pageInfo { hasNextPage endCursor }`, including the comments inside a thread (a follow-up query on the thread by its id).

Use a small page size (for example `first: 2`) so that every list, and at least one thread's comments, take more than one page. Save every response.

In `engine/test/fixtures/review-comments/`:

- the queries, exactly as run;
- each response as JSON, named so that it is clear which query and which cursor produced it;
- a `README.md` saying what the pull request held, which item is which, the page size used, and that the names were replaced.

Replace account names, repository names, ids, cursors and URLs with made-up ones, consistently across all files (an id or cursor that appears in two responses gets the same replacement), following `docs/agents/working-on-palantir.md`.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] The pull request held every item listed above
- [x] `engine/test/fixtures/review-comments/` holds the queries, every response, with more than one page for each list and for a thread's comments, and a README
- [x] No real account, repository, id, cursor, URL, path or name is left in the fixtures, and replacements are consistent across files

## Comments

- Decision: the developer writes the queries here, and ticket 09's reader must send queries of the same shape, so that the fixtures are real responses to what it asks. The spec lists the fields but not the queries; capturing them is the step only a human can do.
- Decision: `diffHunk` is asked for although the spec's field list doesn't name it, because the fixer's prompt gives each thread comment a "diff excerpt" (spec, "The run"). If ticket 10 builds the excerpt from git instead, the field is simply unused.
- Not blocked by earlier tickets, so that the fixtures are ready when ticket 09 is reached; it is a human's ticket, so agents don't take it out of the spec's order.
- Decision: no items from another account. The developer works alone on these pull requests, so nobody else comments. The rule that skips other people's comments stays, and is tested with made-up input (ticket 07).
- Found while capturing: a comment on a whole file comes back with `line` and `originalLine` 1, and only `subjectType: FILE` tells it apart from a comment on line 1. Ticket 09 handles it.
- The page sizes differ by list, so that each takes more than one page; the README gives them.
