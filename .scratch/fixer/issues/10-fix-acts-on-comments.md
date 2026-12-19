# 10: `isengard fix` acts on the developer's comments

**What to build:** `isengard fix <ticket>` reads the developer's own comments on the pull request (ticket 09), chooses what to send (ticket 07), and gives them to the fixer alongside any note and the failing check. The summary comment answers every comment. See the spec's "Reading the comments", "Refusals" (rule 6), "The run" (**Prompt**), "The report" and "Records and ticket states", and ADR 0018.

- **Reading:** after refusals 1 to 5, `fix()` calls `readReviewComments`. If that fails, the fix is refused with `gh`'s message, also when there is a note.
- **Handled ids:** the comment ids in the ticket's records with outcome `fixed`. A fix that ended `check-failed` or `not-fixed` handled nothing.
- **Refusal 6** becomes the spec's full rule: no note, no unhandled comment, and the ticket is not `check-failed`.
- **The prompt** gains the comments, each with its label (`C1`, `C2`, … in order), path, line and diff excerpt (for thread comments), the threads already handled under "already handled, leave alone", next to the note (`N`) and the check (`K`). If an earlier fix of these comments pushed commits but ended `check-failed`, the prompt says so.
- **The report** has an entry for every label; a missing one is asked for once, as in ticket 04.
- **The summary comment:** one entry per comment, with a link to it and the fixer's explanation; then the note's entry and the check's result as in tickets 04 and 06; then the marker. No replies in threads, and threads are never resolved.
- **Records:** the `fix` object gains the labelled comments with their ids (and their kind, path, line and url), so that later fixes know what was handled.

Covers stories 1, 11, 12, 13, 14, 15, 16 (alongside comments) and 20.

**Blocked by:** 07, 09

**Status:** done

- [x] `isengard fix <ticket>` with no note runs on a ticket with unhandled comments by the account, and is refused as "nothing to fix" when there are none and the ticket isn't `check-failed`
- [x] A failing comment read refuses the fix with `gh`'s message, also with a note, before any sandbox is made
- [x] The prompt holds each sent comment with its label, path, line and diff excerpt, the handled threads under "already handled, leave alone", the note and the check output when present
- [x] Others' comments, Isengard's own comments and resolved threads never reach the prompt
- [x] After a `fixed` fix, a second fix doesn't send its reviews and plain comments again, and leaves its still-open threads alone unless the account replied; after a `check-failed` or `not-fixed` fix, they are sent again
- [x] When an earlier fix of these comments ended `check-failed` after pushing, the prompt says so
- [x] The summary comment has one entry per comment, linking to it, plus the note's and the check's entries and the marker; no thread is replied to or resolved
- [x] The ticket record's `fix` object holds the labelled comments with their ids
- [x] Tests in `engine/test/fix.test.ts`, with the fake publisher returning comments, cover comments only, comments and a note, the "nothing to fix" refusal, a failing read with a note, a second fix after a `fixed` one (with and without a reply in a handled thread), comments sent again after `not-fixed`, and the summary's entries

## Comments

- Decision: the order of labels follows ticket 07's output order (by time, a thread's comments together), so that `C1`… are stable between `--list` and the fix.
- Decision: the diff excerpt is the thread comment's `diffHunk` from GitHub when present, since the line may have moved since (outdated threads).
- Decision: a handled thread's comments go to the prompt as bullet lists under "Threads already handled, leave alone" without labels, so the report needs no entry for them.
- Decision: the summary heads each comment's entry "Comment C<n>" as a link to the comment; the earlier-`check-failed` note is based on the comment ids in `check-failed` fix records.
- Real `gh` output was not run here: the reader (ticket 09) is tested against saved fixtures; this ticket uses the fake publisher only.
- Found in review: a `fixed` fix settles an earlier `check-failed` one, so a later reply in the thread no longer brings up the failed check. The prompt says the earlier fix's commits, "if any", are on the branch, since it may have made none.
