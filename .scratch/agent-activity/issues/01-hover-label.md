# 01: Hovering over an agent says what it is working on

**What to build:** pointing at an agent, on a map, a card or the timeline, shows a two-line label: the ticket's key and title, then the role and its latest step. See "What a run is about" and "The hover label" in `.scratch/agent-activity/spec.md`.

- **`/state`:** each run gains `title` and `ticketKey`, for live runs (from the live status) and for runs with a record (from the ticket file). A project without Isengard gets null for both.
- **Label:** both lines, with every fallback the spec lists. It lives outside the part of the page each refresh rebuilds, so it stays up without flickering, and it goes away when its agent does.
- **Maps:** the page finds the agent under the pointer from the walkers' positions, at any screen size. That agent stands still while pointed at, and walks on afterwards.
- **Demo:** its runs have made-up titles, one of them with a key.

Covers stories 1, 2, 3 and 5, and the hover part of 6, 14 and 16.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Over HTTP, `title` and `ticketKey` are right for a live run, a run with a record, a missing ticket file, no `ticketKey` setting, an invalid pattern and a project without Isengard; none of these fails the scan
- [ ] A leading ticket number is removed from the title
- [ ] The label's text is tested for a key, no key, no title, no ticket, a live run and a finished run
- [ ] HTML in a title or a step shows as text
- [ ] Finding the agent under the pointer is tested with a scaled canvas, overlapping agents, and a pointer over empty ground
- [ ] The label survives a refresh of the page, on a map and on a card
- [ ] `npm test` at the root passes

## Comments
