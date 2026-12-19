# Real review comments from GitHub

Captured on 2026-12-19 for ticket `.scratch/fixer/issues/08-capture-gh-fixtures.md`, from a test pull request, with `gh api graphql`. The `.graphql` files are the queries exactly as run; `owner`, `name`, `number`, the page sizes and the cursor were passed as variables.

Account and repository names, ids, cursors and URLs were replaced with made-up ones, the same way in every file. Everything else is as GitHub returned it.

| Responses                     | Query                     | Page size                           | `after`                                                           |
| ----------------------------- | ------------------------- | ----------------------------------- | ----------------------------------------------------------------- |
| `threads-page-1` to `-3`      | `threads.graphql`         | `first: 2`, and `commentsFirst: 1`  | none, then the previous page's `endCursor`                        |
| `thread-comments-page-2.json` | `thread-comments.graphql` | `first: 1`, `thread: PRRT_example2` | `cursor-3`, the end of that thread's comments in `threads-page-1` |
| `reviews-page-1` to `-3`      | `reviews.graphql`         | `first: 2`                          | none, then the previous page's `endCursor`                        |
| `comments-page-1` and `-2`    | `comments.graphql`        | `first: 1`                          | none, then the previous page's `endCursor`                        |

What the pull request held:

| Item            | What it is                                                                                                        |
| --------------- | ----------------------------------------------------------------------------------------------------------------- |
| `PRRT_example1` | A comment on a whole file. `subjectType` is `FILE`, yet `line` and `originalLine` are 1, and `diffHunk` is empty. |
| `PRRT_example2` | An open thread with a reply by the same account, so its comments take two pages.                                  |
| `PRRT_example3` | A resolved thread.                                                                                                |
| `PRRT_example4` | An outdated thread: `line` is null and `originalLine` is set.                                                     |
| `PRRT_example5` | A thread of a review that was started and not submitted (`PENDING`).                                              |
| `PRR_example1`  | A submitted review with a summary.                                                                                |
| `PRR_example4`  | The `PENDING` review: `submittedAt` is null.                                                                      |
| other reviews   | Reviews with an empty body. GitHub makes one for every single line comment and reply.                             |
| `IC_example1`   | A plain comment.                                                                                                  |
| `IC_example2`   | A plain comment holding the marker `<!-- isengard -->`.                                                           |

Every item is by the signed-in account, so nothing here has `viewerDidAuthor: false`. A test that needs another author's item changes a copy of these responses.
