# 06: `isengard finish` refreshes an open final pull request

**What to build:** running `isengard finish` again, for example after a review led to a new ticket, updates the ticket list in the open final pull request and keeps everything else. See "An open pull request" and "The list of tickets" in `.scratch/feature-branches/spec.md`.

- **Refresh:** `finish` makes the same checks as before, then replaces only what is between the two markers. When either marker is missing, it adds the list, with its markers, at the end.
- **Left alone:** the title, the rest of the text and the draft state. A draft, or a pull request opened by hand, is treated like any other.
- **Publisher** (`engine/src/publisher.ts`): two new methods read and replace a pull request's text.
- **Output:** it says whether the pull request was opened, updated or already up to date, and prints its URL.
- **Docs:** `engine/README.md`.

Covers story 13.

**Blocked by:** 05

**Status:** ready-for-agent

- [ ] After a new ticket is merged, `finish` updates the list and opens no second pull request
- [ ] Text the developer wrote before and after the list is kept exactly
- [ ] A pull request without markers gets the list at the end, and running `finish` again doesn't add it twice
- [ ] The title and draft state don't change
- [ ] With nothing to change, the pull request is not edited
- [ ] With an open ticket or a conflict, `finish` refuses and doesn't touch the open pull request
- [ ] The new publisher methods are tested against a fake `gh` script
- [ ] `engine/README.md` is updated; `npm run check` in `engine/` passes

## Comments

- New `ghPublisher` methods are plain methods that return promises, not `async` ones: see `docs/agents/lessons.md`.
