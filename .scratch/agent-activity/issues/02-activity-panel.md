# 02: Clicking an agent opens its activity

**What to build:** clicking an agent on a map, a card or the timeline opens the activity panel, with everything the run's agent said and did in its latest attempt, and its retro. This ticket reads the activity once, on opening; ticket 03 makes it follow a live run. See "The activity panel", "Reading activity" and "Safety" in `.scratch/agent-activity/spec.md`, and "Activity" in `CONTEXT.md`.

- **`GET /activity`** as the spec describes it, with its limits and refusals. `/state` and the actions on cards don't change.
- **Multi-line commands** follow the spec's rule. The log doesn't mark where a command ends, so a script's body can look like the agent talking.
- **Panel:** its header, the four kinds of entry, commands that expand, the count of earlier attempts, and the retro under its own heading. It opens at the newest entry, and closes with Escape or its button. A refresh of the page doesn't close or redraw it.
- **Ways in:** a click or a tap on a map, and a real button on cards and the timeline, which works from the keyboard.
- **Demo:** its runs have made-up activity.

Covers stories 6, 7, 14, 15 and 16, the opening part of 4, and the reading part of 17.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] Over HTTP, activity is right for a live log, a finished one with a retro, one without a retro, and one with several attempts
- [ ] The fixtures are real logs, one from each provider, scrubbed as `docs/agents/working-on-palantir.md` says; one holds a here-document whose body looks like messages, and all of it belongs to its command
- [ ] A test checks that no line of an attempt is lost
- [ ] A file over 2 MB returns its end, and the first entry says the start is missing
- [ ] Refused: a path, `..`, a link that leaves the logs folder, a file that isn't a log, a retro's own name, an unknown project, a foreign `Host` and a foreign `Origin`
- [ ] HTML in any kind of entry shows as text
- [ ] The panel opens from the keyboard on a card and on the timeline, and focus returns there when it closes
- [ ] `README.md` describes the label and the panel; `npm test` at the root passes

## Comments
