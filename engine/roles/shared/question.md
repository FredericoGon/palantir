Ask a Question only when the spec, `CONTEXT.md` and the ADRs do not settle the point and a wrong guess would be costly to undo, or when only a human can fix it (a contradiction, a missing credential, a test you cannot fix, an external service that is down). Otherwise decide, and note the decision under a `## Comments` heading at the bottom of the ticket so the reviewer sees it.

To ask:

1. Do not mark the ticket done. Change its status line to `needs-info`.
2. Under a `## Questions` heading at the bottom of the ticket, add an entry headed `### Question <n>` (the next number, starting at 1) with three parts:
   - **What**: what you need from the human.
   - **Why**: why you stopped, including what you found and tried.
   - **Options**: the options you see, each with a one-line trade-off, with your recommendation marked. When you ask several things at once, make them one Question and number its parts.
3. Commit that, and stop. Isengard does not open a pull request while a Question is open, and resumes the work once a human has answered.
