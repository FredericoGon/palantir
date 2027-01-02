# Palantír

A read-only window onto [Sandcastle](https://github.com/mattpocock/sandcastle) agents running across all your projects, styled like an 8-bit handheld RPG.

Each project is a place in Middle-earth drawn as a little tile map. Each agent role is a member of the Fellowship, and while a run is live its character walks around that project's map, with what it's doing shown in a dialog box underneath.

It never talks to the agents. It only reads the log files Sandcastle already writes.

## Run it

Needs Node 18 or newer. No dependencies to install.

    git clone https://github.com/FredericoGon/palantir.git
    cd palantir
    npm start

Open http://localhost:4321. The server listens on your own machine only.

- `?variant=A|B|C|D` or the ← → keys switch layout: Council (board), Chronicle (24-hour timeline), Realms (maps, the default) and What's next (what you could pick up now). What's next is there only when [`whatsNext`](#whats-next) is on in `palantir.config.json`, or in demo mode; otherwise `?variant=D` opens Realms.
- Tick **demo** (or add `&demo=1`) to add one fake project per place, each with agents at work, so you can check every map. In demo mode, What's next shows only made-up projects and lessons, and reads nothing from your projects or GitHub.
- **Hover label:** pointing at a live agent on a map, or at a run's sprite on a card or the timeline, shows a two-line label with the ticket's key and title (or agent and branch without Isengard) and the role with its latest step or outcome. A walking agent pauses while pointed at so you can click it.
- **Activity panel:** clicking or tapping an agent on a map, or activating its sprite button on a card or the timeline (mouse or keyboard), opens the activity panel for that run's latest attempt: agent messages as plain text, commands that fold to their first line and expand on click, dimmed Sandcastle phase lines, highlighted errors, the count of earlier attempts in the log, and the run's retro under its own heading. For a finished Isengard run, **Chat about this run** confirms the approximate conversation size (and when tokens are sent: with your first message for Claude Code, or when the chat opens for Antigravity), whether an earlier chat is continued, whether Isengard is working in the project, and a choice of model. See [Opening a command in your terminal](#opening-a-command-in-your-terminal) for the run-log and read-only follow-up chat commands. The chat button is greyed out with the reason while the run or its retro is still going, when the run has no record or its conversation can't be opened, or when the project's Isengard is older than `0.23.0`. (Reopening the copy later directly in the provider's program, without Isengard, is not read-only.) Press Escape or click **close** to close the panel and return focus.
- **Waiting for you:** in Realms and Council, a project's ticket list starts with the tickets only you can unblock and which others each one holds up. Click one to go to its card. It needs Isengard 0.27.0 or newer in that project.

## Where it looks

It scans `<projects folder>/*/.sandcastle/logs/*.log` and `.sandcastle/worktrees/`, one level deep. The projects folder is `~/projects` unless you set one:

    PROJECTS_DIR=~/work npm start

or `projectsDir` in `palantir.config.json` (below).

What it needs from Sandcastle:

- **File logging**, which is Sandcastle's default. Runs using `logging: { type: "stdout" }`, or a log path outside `.sandcastle/logs/`, won't show.
- Any sandbox works (bwrap, Docker, Podman, none), since the log is written on the host.
- It reads Sandcastle's human-readable log text, which isn't a stable interface. A Sandcastle release that rewords its logs can confuse the running/done/failed detection.

A run counts as running when its log has no end marker and changed in the last 90 seconds; with no end marker and older than that, it shows as lost.

## Characters and places

A run's role is the first word of its `name` option: `worker`, `reviewer:01-login`, `planner-auth`.

| Role | Character |
|---|---|
| planner | Gandalf |
| worker, implementer, builder | Samwise |
| reviewer | Legolas |
| tester | Gimli |
| merger | Aragorn |
| fixer | Boromir |
| unnamed (`agent`) | Frodo |
| anything else | Frodo, Merry or Pippin, picked by name |

Places: `shire`, `rivendell`, `rohan`, `minas-tirith`, `lothlorien`, `erebor`, `isengard`, `helms-deep`, `moria`, `bree`. A project with no place assigned takes a free one, always the same for the same name.

## Isengard

Isengard (in `engine/`) runs Sandcastle agents on a project's ready tickets: `isengard run` takes each ticket in the tickets folder (`.scratch/` unless `ticketsDir` says otherwise), runs the pipeline (implementer, then reviewer) in its own sandbox and branch, and opens a pull request for it (a draft one if the agent got blocked). It needs only Node 20 or newer, so the project can be in any language.

### Install

    npm install --save-dev --save-exact @fredericogon/isengard

Pin the exact version, so a new release can't change how a project runs until you upgrade it. For a project that isn't a JavaScript project, install it into a folder of your choice instead and call `node_modules/.bin/isengard` from the project. Sandcastle is a pinned dependency of Isengard, so you don't install it yourself.

To try an unreleased version, build `engine/` from a clone of this repo (`npm install && npm run build`) and install it from that path instead.

### Config

The project's settings live in the committed file `.isengard/config.json`. Every key is optional and unknown keys are rejected:

    {
      "baseBranch": "main",
      "ticketsDir": ".scratch",
      "branchPattern": "sandcastle/{feature}/{name}",
      "pipeline": ["implementer", "reviewer"],
      "agents": { "reviewer": { "model": "claude-opus-5-5" } },
      "sandbox": "bwrap",
      "setup": ["npm install"],
      "copyToWorktree": ["node_modules"],
      "maxTickets": 3
    }

`baseBranch` is where finished work goes. A project that collects each feature on a branch of its own sets `"featureBranch": "feature/{feature}"`: Isengard then works on the feature whose branch is checked out, and that branch takes the place of `baseBranch` for its tickets (see [One pull request per feature](engine/README.md#one-pull-request-per-feature)). `agents` changes a role's agent settings (`provider`, `model`, `effort`, `tools`, `mcpServers`), never its instructions. `sandbox` is one of `bwrap`, `docker`, `podman`, `seatbelt`, `no-sandbox`. `setup` is a list of shell commands run in the sandbox from the repository root before any agent starts, one at a time and in order: each starts after the one before has succeeded, in a shell of its own (a `cd` or a variable does not carry over), and the first failure stops the rest and fails the run, naming the command. Put no secrets in the file. Run records go to `.isengard/`, which ignores its own contents.

### Credentials

The agent's credentials stay out of the config. Sandcastle only passes into the sandbox the variables declared in the project's gitignored `.sandcastle/.env`, so declare the agent's token there, for Claude Code:

    CLAUDE_CODE_OAUTH_TOKEN=

Fill in the value (generate one with `claude setup-token`), or leave it empty to take it from the same variable in your environment. Gitignore `.sandcastle/.env` and commit a `.sandcastle/.env.example` without the value.

### Run

    isengard run --dry-run         # list the ready tickets and their branches, change nothing
    isengard run                   # work through the ready tickets
    isengard run --max-tickets 2   # stop after two tickets

Never type a bare `npx isengard`: if the command isn't installed in the project, npx downloads and runs an unrelated npm package that happens to be called `isengard`. Use `npx --no isengard …` (which fails instead of downloading) or a package script.

In this repo, `npm install` also installs and builds `engine/`, and `npm run isengard -- run` runs it.

Run it from the base branch with no uncommitted changes to tracked files. It exits non-zero on a config error or failed preflight check, and zero after a session even if some tickets failed.

## Config

Copy `palantir.config.example.json` to `palantir.config.json` (gitignored) to choose the projects folder, give projects their places, choose which come first (`order`; unlisted projects follow by name), map extra roles to characters (`gandalf`, `sam`, `legolas`, `gimli`, `aragorn`, `boromir`, `frodo`, `merry`, `pippin`), and optionally set `terminal`. Changes to `places`, `order`, `roles`, and `terminal` apply without a restart; `projectsDir` needs one.

### What's next

Two optional settings in the gitignored `palantir.config.json` control the What's next view. Palantír rereads them on each request, so edits take effect without restarting.

```json
{
  "whatsNext": true,
  "sessionLessons": {
    "folder": "~/notes/session-lessons",
    "command": "/review-session-lessons"
  }
}
```

- `whatsNext`: `true` turns the view on, and hides each project's list of ideas in the other views, since What's next lists them. Leave it out or set it to `false` to keep the view off. Any other value also leaves it off, and shows a configuration error on the page.
- `sessionLessons`: where the lessons from your own chat sessions wait for a review. `folder` is the folder with their Markdown files (`~` is allowed) and `command` is the text that the copy button copies, for reviewing them. Both are required. Leave `sessionLessons` out to hide the session lessons part; an invalid value shows an error in that part.

### Using Palantír from another device

Palantír listens only on `127.0.0.1` on the computer running it. A private-network tool on that computer, such as [`tailscale serve`](https://tailscale.com/docs/features/tailscale-serve), forwards requests to Palantír and controls who can reach it. The forwarded requests must keep the host name and any port from the browser's address.

With Tailscale Serve, this command makes Palantír available to your tailnet at `http://my-server.example.ts.net`. It stays on in the background until you turn it off:

```bash
tailscale serve --bg --http=80 4321
```

To turn it off:

```bash
tailscale serve --http=80 off
```

Add the optional `allowedAddresses` array alongside your other settings in the gitignored `palantir.config.json`.

```json
{
  "allowedAddresses": ["my-server.example.ts.net"]
}
```

Use the host name from the browser's address. Include the port for a non-default port, as in `my-server.example.ts.net:8443`. Leave out the scheme, path and wildcards. Host names must match exactly, ignoring case. With no port in an entry, the name matches only on the browser's default ports (80 for HTTP and 443 for HTTPS).

Palantír rereads the list on each request, so edits take effect without restarting. If you omit the list or leave it empty, access is local only. An invalid list also limits access to the local computer and shows a configuration error on the local page. If you open Palantír at an unlisted address, the refusal points you to `allowedAddresses` in `palantir.config.json`.

**Palantír has no password. Anyone who can reach a listed address can read project data and press every action button available there. Never expose Palantír to the public internet, including through Tailscale Funnel.**

### Opening a command in your terminal

When you open Palantír through `localhost` on its own computer, **Open in terminal** opens the run's log in your configured terminal. To start a read-only follow-up chat there, choose **Open in terminal** in the **Chat about this run** dialog.

When you open Palantír at a listed address, the activity panel still shows the run's activity and available chats. The run-log controls are hidden. **Chat about this run** offers **Copy command** regardless of the `terminal` setting. Run the copied command on the computer running Palantír, for example over SSH. If your browser refuses clipboard access, the dialog shows the command so you can copy it by hand.

Set `terminal` in `palantir.config.json` to a list of strings: the program to run followed by its arguments, with `"{command}"` as its own entry once in the arguments. Palantír replaces `"{command}"` with the program and its arguments as separate entries (for a log, `tail`, `-n`, `+1`, `-F`, and the log's full path; for a follow-up chat, the project's own `isengard chat …`) and starts the terminal directly (never through a shell) in the project's folder, detached so the terminal stays open if Palantír stops.

Because `palantir.config.json` is local to each computer, each machine sets the terminal it has. If your terminal needs one text, a launch file, or extra setup, point `terminal` at a small script of your own (for example `["/path/to/my-terminal", "{command}"]`). It receives the command and its arguments as its own arguments (`"$@"`). When you connect through `localhost` with `terminal` omitted, the activity panel offers **Copy command** for both logs and follow-up chats. It copies `tail -n +1 -F '<path>'` for logs and `cd '<project>' && ./node_modules/.bin/isengard chat …` for follow-up chats, quoted for a shell.

This one has been tried, with Xfce's terminal on Linux and Palantír running as a systemd user service:

```json
"terminal": ["systemd-run", "--user", "--scope", "--quiet", "xfce4-terminal", "-x", "{command}"]
```

By default, stopping or restarting a systemd service also stops every program it started. The `systemd-run` part puts the terminal outside Palantír's service, so the window stays open.

This one has also been tried, with Terminal.app on macOS and Palantír started from a terminal with `npm start`. Terminal.app can't take a command on its command line, so the script writes a small `.command` file that goes to the project's folder and runs the command, then opens it:

```json
"terminal": ["/path/to/open-in-terminal.sh", "{command}"]
```

```bash
#!/bin/bash
folder=$(mktemp -d "${TMPDIR:-/tmp}/palantir-terminal.XXXXXX")
launcher="$folder/run.command"
{
  printf '#!/bin/bash\n'
  printf 'rm -rf %q\n' "$folder"
  printf 'cd %q || exit 1\n' "$PWD"
  printf 'exec'
  printf ' %q' "$@"
  printf '\n'
} > "$launcher"
chmod +x "$launcher"
exec open -a Terminal "$launcher"
```

Make the script executable. A Palantír started from a sandboxed tool may not be allowed to run `open`.

## Art

All tiles and sprites are original pixel art drawn in code in `index.html` (`PLACES`, `TILES`, `CHARACTERS`). Fonts: Press Start 2P and VT323 from Google Fonts. This is an unofficial fan project; Middle-earth names belong to their owners.
