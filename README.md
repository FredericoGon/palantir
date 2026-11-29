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

- `?variant=A|B|C` or the ← → keys switch layout: Council (board), Chronicle (24-hour timeline), Realms (maps, the default).
- Tick **demo** (or add `&demo=1`) to add one fake project per place, each with agents at work, so you can check every map.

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

## Config

Copy `palantir.config.example.json` to `palantir.config.json` (gitignored) to choose the projects folder, give projects their places, and map extra roles to characters (`gandalf`, `sam`, `legolas`, `gimli`, `aragorn`, `boromir`, `frodo`, `merry`, `pippin`). Changes to places and roles apply without a restart; `projectsDir` needs one.

## Art

All tiles and sprites are original pixel art drawn in code in `index.html` (`PLACES`, `TILES`, `CHARACTERS`). Fonts: Press Start 2P and VT323 from Google Fonts. This is an unofficial fan project; Middle-earth names belong to their owners.
