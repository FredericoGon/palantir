# 07: Choose which of the developer's comments to send

**What to build:** the rules that decide which pull request comments go to the fixer, as one pure function in `engine/src/core/`, with no git, `gh` or file access. See the spec's "Reading the comments" (from "Choosing what to send…") and ADR 0018. Ticket 09 reads the comments from GitHub, and ticket 10 wires the function into `isengard fix`.

**Input:** the reader's result, whose type this ticket defines in `engine/src/core/` for ticket 09 to return: the signed-in account; the review threads (`id`, `path`, `line`, `originalLine`, `isResolved`, `isOutdated`, and their comments, each with the review it belongs to and that review's state); the reviews (`id`, `body`, `state`, `submittedAt`); and the plain comments. Every item carries its author, `url`, `createdAt` and `viewerDidAuthor`. Plus the ids handled so far.

**Output:** the items to send, in order, each with its id, `kind` (`thread`, `review` or `comment`), path, line, `outdated`, author, body and url; the threads already handled, to go to the fixer under "already handled, leave alone"; and the skipped items, each with a reason: `other-author`, `isengard`, `resolved` or `handled`.

The rules:

- **Whose:** `viewerDidAuthor` decides. Names are never compared. Anyone else's comment is skipped as `other-author`.
- **Isengard's own:** a comment holding the marker `<!-- isengard -->` (the constant from ticket 01) is skipped as `isengard`, and so is an older "look again" comment without it, recognised by its fixed closing sentence ("This update holds code you haven't seen. …", from `lookAgainComment` in `engine/src/merge.ts`).
- **Threads:** unresolved threads count, outdated or not; resolved ones are skipped as `resolved`. A thread is sent when it holds a comment by the account that isn't handled; the account's comments in it are sent in order, and other people's are listed as skipped.
- **Threads handled before:** a thread still open whose comments by the account are all handled goes under "already handled, leave alone". A reply by the account makes it count again, with the whole of the account's side of it sent.
- **Reviews and plain comments:** sent once, unless empty; handled ones are skipped as `handled`. A review's line comments are treated as threads, not as part of the review.
- **Drafts:** a review in state `PENDING` is ignored, along with its comments.
- **Edits:** editing a handled comment doesn't make it count again.

Covers stories 11, 12, 13, 14 and 15.

**Blocked by:** 06

**Status:** ready-for-agent

- [ ] The function and its input and output types live in `engine/src/core/` and touch no git, `gh` or files
- [ ] Only the account's comments are sent, decided by `viewerDidAuthor`; others are skipped as `other-author`
- [ ] Comments with the marker, and old "look again" comments without it, are skipped as `isengard`
- [ ] Unresolved threads are sent, outdated or not; resolved threads are skipped as `resolved`
- [ ] A thread whose account comments are all handled goes under "already handled"; a new reply by the account sends the account's whole side of it again
- [ ] Reviews and plain comments are sent once, never when empty, and skipped as `handled` afterwards; a review's line comments are threads
- [ ] The items to send come in the stable order given under Comments
- [ ] A `PENDING` review and its comments are ignored; an edited handled comment stays handled
- [ ] Tests in a new `engine/test/core-fix-comments.test.ts` cover the account's and others' comments; resolved, outdated and handled threads; a reply to a handled thread; pending reviews; empty review bodies; comments with the marker; and an old "look again" comment without it

## Comments

- Blocked by 06 only to keep the spec's "Delivery order" (the typed note end to end first, then the GitHub comments); the function itself needs nothing from tickets 04 to 06.
- Decision: the items to send come in a stable order, by the time of each item (a thread by its first comment to send), with a thread's comments kept together in their own order. Ticket 10 labels them `C1`, `C2`, … in that order, so `--list` and the fix agree.
- Decision: a skipped thread comment carries the thread's `path` and `line`, so that `--list` (ticket 11) can say where it was.
- Decision: the input type is defined here, from the spec's field list, so that this ticket doesn't wait for the real `gh` fixtures; ticket 09 must return it and may adjust it to what the fixtures show.
