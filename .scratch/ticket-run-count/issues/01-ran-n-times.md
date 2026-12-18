# 01: The ticket line says "ran N times"

**What to build:** in `index.html`, the end of a ticket's first line reads `ran once` when the ticket's `attempts` is 1 and `ran <n> times` otherwise, instead of `<n> attempt(s)`. See the spec.

**Blocked by:** None

**Status:** ready-for-agent

- [ ] A ticket with `attempts: 1` shows `<outcome> · ran once`, and one with `attempts: 2` shows `<outcome> · ran 2 times`, in every layout that shows the line
- [ ] No other text, field or response changes: `server.mjs` and the tests of `attempts` are untouched
- [ ] The word "attempt" no longer appears in that line; the check marker is unchanged
- [ ] `cd engine && npm run check` and `npm test` at the root pass
