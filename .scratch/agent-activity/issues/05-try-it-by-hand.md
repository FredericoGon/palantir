# 05: Try it by hand, and add the terminals that work

**What to build:** nothing in code. A human tries the whole feature on a real run, then adds to `README.md` an example for each terminal that worked. See "Testing Decisions" in `.scratch/agent-activity/spec.md`.

There is no Isengard release: other computers get this by updating their Palantír clone. The macOS check can follow later without holding up the rest.

Covers the checks by eye of stories 1 to 17.

**Blocked by:** 03, 04

**Status:** ready-for-human

- [ ] Hovering over and clicking a walking agent is easy, on a wide and on a narrow window, in light and in dark
- [ ] A live run is followed from its start to its retro, and on to the next agent
- [ ] Long commands are readable, and text shown as the wrong kind is rare enough not to matter
- [x] The terminal opens on Linux, and `README.md` has its example
- [ ] The terminal opens on macOS, and `README.md` has its example

## Comments

- 2026-12-24, Linux terminal: tried with Xfce's terminal, from a Palantír running as a systemd user service. The terminal followed a real run's log and kept running after the service stopped. This was checked from the running programs, not by eye. The other checks are still open.
