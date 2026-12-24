# Spec: Click an agent to follow its activity

**Status:** planned

Idea #188. It uses the terms Activity, Run, Retro, Run record, Live status, Session, Provider and Place in `CONTEXT.md`. "Log" here means only the file Sandcastle writes.

## Problem Statement

A developer watching an agent walk around its map in Palantír can't see what it is doing beyond its last few actions. To follow it, they must work out the name of the right log file and run `tail -f` on it in a terminal. They also can't tell from the map which ticket an agent is working on.

## Solution

Hovering over an agent shows a two-line label: what the work is, and what the agent is doing right now. Clicking it opens the **activity panel**, which follows the run's activity live, or shows all of it when the run is over. From the panel, one button opens the log in the developer's own terminal.

## User Stories

1. As a developer, I want to hover over an agent and see its ticket's title, so that I know what it is working on.
2. As a developer whose tickets have a key in another tracker, I want the label to start with that key, so that I recognise the work at once.
3. As a developer, I want the label to show the role and its latest step, so that I know what is happening without clicking.
4. As a developer, I want to click an agent on the map and see its activity live, so that I don't have to find its log file.
5. As a developer, I want a walking agent to stand still while I point at it, so that I can click it.
6. As a developer, I want to open the same panel from cards and the timeline, for finished and failed runs too, so that I can read what went wrong.
7. As a developer, I want the agent's messages to stand out and long commands to be folded, so that I can follow its thinking.
8. As a developer, I want the panel to follow new activity until I scroll up, so that I can read something without losing my place.
9. As a developer, I want the panel to stay on the run when it ends and show its outcome and retro, so that I don't miss the ending.
10. As a developer, I want a link to the next agent on the same ticket, so that I can keep following the ticket.
11. As a developer, I want to open the log in my own terminal, so that I can keep it beside my other work.
12. As a developer who has set no terminal, I want to copy the command instead, so that I can paste it where I like.
13. As a developer with two computers, I want the terminal set on each, so that each opens the one it has.
14. As a developer who uses Sandcastle without Isengard, I want hover and click to work there too, so that I can follow those runs.
15. As a developer using the keyboard, I want to open the panel from a card or the timeline, so that I don't need a mouse.
16. As a developer trying the demo, I want fake activity, so that I can see the panel without a run.
17. As a developer, I want no other website to be able to read activity or open my terminal, so that Palantír stays safe to leave running.

## Implementation Decisions

Only Palantír changes (`server.mjs`, `index.html`, its config example and `README.md`). Isengard doesn't change, so there is no engine release. Palantír keeps zero dependencies.

### What a run is about

- Each run in `/state` gains `title` (text or null) and `ticketKey` (text or null).
- **A live run has no record yet.** When the session is running and its current role and ticket match the run's log name, by the rule that already finds the session's log, the run takes its ticket and title from the live status.
- **A run with a record** takes its title from the first heading of the record's ticket file. If that file isn't in the developer's checkout, `title` is null.
- A leading ticket number is removed from the title (`03: Watch keeps…` becomes `Watch keeps…`).
- **`ticketKey`** is the first match of the project's own `ticketKey` setting (`.isengard/config.json`) in the feature's name, ignoring case, in capitals. This is the engine's rule for pull request titles. No setting, an invalid pattern or no match gives null; it never makes the scan fail.

### The hover label

- **Line 1:** `<key> · <title>`. Without a key, `<feature>/<NN> · <title>`. Without a title, the ticket id alone. Without a ticket, the run's agent name and short branch.
- **Line 2:** `<role> · <latest step>`, where the latest step is what cards already show. For a finished run it is `<role> · <outcome>`.
- Each line is cut to one line with an ellipsis. All text is escaped.
- It appears over live agents on a map, and over a run's sprite on cards and the timeline. The label is drawn outside the part of the page that each refresh rebuilds, so that it doesn't flicker.
- On a map, the page finds the agent under the pointer from the walkers' positions, scaled from canvas to screen size, with a small margin. The nearest one wins when several overlap. The pointer becomes a hand, and that agent stands still while pointed at.

### The activity panel

- It is a panel of its own, separate from the reading pane that shows specs and tickets, and also outside the rebuilt part of the page. Escape or its close button closes it.
- Clicking or tapping an agent on a map opens it. On cards and the timeline, a run's sprite is a real button, so the keyboard works.
- **Header:** the character, role, both parts of the hover label, the status, and the time running (or the run's duration once over).
- **Body:** the run's entries in order:
  - agent messages as plain text, with line breaks kept;
  - commands and other tool calls as their first line, which expands to the whole text;
  - Sandcastle's own lines (setup, commits, idle notices) dimmed;
  - errors highlighted.
- It asks for new activity every 2 seconds while the run is live, and stops once the run is over and its retro has ended, or when the panel closes. Expanded entries stay expanded as new ones arrive.
- It opens at the newest entry and follows. Scrolling up stops that and shows **Jump to latest**.
- When the run ends, the panel stays on it and shows its outcome, then the retro's activity under a "Retro" heading. If another run on the same ticket starts, a link to it appears. The panel never switches by itself.
- One log can hold several attempts. The panel shows the latest one, as the rest of Palantír does, and says how many earlier ones the file holds.

### Reading activity

- `GET /activity?project=<name>&file=<log file name>` returns `{ entries, earlierAttempts, status, retro }`. `entries` and `retro.entries` hold `{ kind, text, tool? }`, with `kind` one of `message`, `tool`, `phase` or `error`. `retro` is null when there is no retro log. A retro log is reached only through its run, never by its own name.
- `file` must be the plain name of a `.log` file directly in that project's `.sandcastle/logs/`. A path, `..`, a link that leaves that folder or an unknown project is refused.
- Entries come only from the last 2 MB of a file. If that cuts the attempt's start off, the first entry says so. The part before it is only searched for run headers, to count earlier attempts and to know when the latest one started.
- A run header inside an open command is that command's text, not a new attempt.
- **Multi-line commands have no end marker in the log**, so their later lines can look like messages. The rule: a tool call starts at a line like `Name(`. It ends at the first line ending in `)` once every here-document opened in it is closed, or just before the next tool call or Sandcastle line. The rule can still misjudge an unusual command. When it does, text may show as the wrong kind, but no line may be lost.
- The actions already shown on cards keep working as they do now.

### Opening a terminal

- `palantir.config.json` gains an optional `terminal`: a list holding a program and its arguments, in which `{log}` stands for the log's full path. For example: `["xfce4-terminal", "-x", "tail", "-n", "+1", "-F", "{log}"]`.
- `POST /terminal` with `{ project, file }` starts it. The page never sends a command or a path. The server checks the project and file as above, puts the path in place of `{log}`, and starts the program directly, never through a shell. It is detached, so closing Palantír doesn't close the terminal.
- A program that can't be started, or fails within a moment, shows its error in the panel. A `terminal` that isn't a list of texts, or has no `{log}`, counts as a configuration error, which the panel shows instead of the button.
- `/state` says only whether a terminal is set, never the command.
- With no `terminal` set, the panel shows **Copy command** instead, which copies `tail -n +1 -F '<path>'` with the path quoted for a shell. If the clipboard is refused, the command appears as selected text, as with ideas.
- The terminal follows the run's own log, with all its attempts. It doesn't follow the retro's log, which is a separate file.
- `README.md` gives an example only for terminals that have been tried. A terminal that needs a launch file can be reached through the developer's own script.

### Safety

- `POST /terminal` uses the same "from Palantír's own page" check as the other actions.
- `GET /activity` refuses a request whose `Host` isn't this Palantír on localhost, or whose `Origin`, when present, is another site.
- Activity can contain anything an agent wrote. It is always shown as text, never as HTML.

### Decision record

ADR 0009 says Palantír's actions are Isengard commands. Opening a terminal is an exception, because it changes nothing in a project; the ADR's consequences say so.

## Testing Decisions

Test what a developer or the page can observe. Everything uses the two seams the root tests already have, with no new ones:

- **The server**, started on a temporary projects folder and called over HTTP, as in `test/fix.test.mjs`:
  - `/state`: `title` and `ticketKey` for a live run, a run with a record, a missing ticket file, no setting, an invalid pattern, and a project without Isengard;
  - `/activity`: a live log, a finished one with a retro, several attempts, a here-document whose body looks like messages, a file over the limit, and every refusal above. One test checks that no line is lost;
  - `/terminal`: a small script stands in for the terminal and writes down its arguments. Cover a path with spaces and quotes, no setting, a bad setting, a missing program, and requests from another site.
- **Functions cut out of `index.html`**, as in `test/failures.test.mjs`: the label's text in each case, finding the agent under the pointer, and the escaping of activity.
- Logs used as fixtures should be real ones, scrubbed as `docs/agents/working-on-palantir.md` says, because hand-made logs have hidden bugs before.
- By eye, by a human: hovering and clicking a walking agent, following a live run to its retro, and opening the terminal on Linux and on macOS.

## Out of Scope

- **The output of commands.** The log doesn't hold it. Isengard could save it, since Sandcastle can pass on each raw line. That becomes its own idea if the panel proves too thin.
- **Continuing a finished run's conversation** in Claude Code or Antigravity: a separate idea.
- Joining or steering a live agent.
- Reading titles from another tracker, which would need a sign-in and the network.
- Finding out which terminal is installed.
- Searching or filtering activity.

## Further Notes

- The demo's fake runs have fake titles, one with a key, and fake activity that grows. Their terminal button does nothing but say so.
- Suggested order: titles and the label; then reading activity and the panel; then the terminal.
