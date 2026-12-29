# 05: Try it by hand, and add the terminals that work

**What to build:** nothing in code. A human tries the whole feature on a real run, then adds to `README.md` an example for each terminal that worked. See "Testing Decisions" in `.scratch/agent-activity/spec.md`.

There is no Isengard release: other computers get this by updating their Palantír clone. The macOS check can follow later without holding up the rest.

Covers the checks by eye of stories 1 to 17.

**Blocked by:** 03, 04

**Status:** ready-for-human

- [x] Hovering over and clicking a walking agent is easy, on a wide and on a narrow window, in light and in dark
- [x] A live run is followed from its start to its retro, and on to the next agent
- [x] Long commands are readable, and text shown as the wrong kind is rare enough not to matter
- [x] The terminal opens on Linux, and `README.md` has its example
- [x] The terminal opens on macOS, and `README.md` has its example

## Comments

- 2026-12-24, Linux terminal: tried with Xfce's terminal, from a Palantír running as a systemd user service. The terminal followed a real run's log and kept running after the service stopped. This was checked from the running programs, not by eye. The other checks are still open.
- 2026-12-27, a real run on Codex: checked by an agent driving the page, with scripted mouse events. The developer hasn't judged it by eye, so the boxes stay open.
  - Hovering showed the label and stopped the walking agent, and clicking opened the panel, at about 850 and 375 pixels wide. Palantír has no separate dark theme, so light and dark look the same.
  - The panel followed the implementer live into its retro, then offered the reviewer as the next agent. That link opened the reviewer, followed to its retro too.
  - Long commands stay on one line until expanded, then wrap inside the panel. No text of the wrong kind was seen in the panel.
  - Found: the hover label and the panel's header can show the last line of a multi-line command as if it were the agent's text. They read the log through `parseRun`, which only skips indented lines, while the panel's list uses `parseActivity`.
  - Found: with the agent at the right edge, the hover label's border goes under the page's scrollbar, because `placeHoverLabel` measures `window.innerWidth`.
- 2026-12-27, by eye: the developer confirmed the first three checks after running five tickets from Palantír that day. The two display problems found above are fixed (PR 326). Only the macOS terminal is left, and it is on the list in #200.
- 2026-12-29, macOS: **Open in terminal** opened Terminal.app following a finished run's log, with Palantír started from a terminal with `npm start`. Terminal.app can't take a command on its command line, so `terminal` points at a small script that writes a `.command` file and opens it. `README.md` has the script. A Palantír started from a sandboxed tool may not be allowed to run `open`. All boxes are done.
