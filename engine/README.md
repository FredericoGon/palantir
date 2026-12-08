# Isengard

Isengard runs Sandcastle agents on a project's ready tickets: `isengard run` takes each ticket in `.scratch/`, runs the pipeline (implementer, then reviewer) in its own sandbox and branch, and opens a pull request for it (a draft one if the agent got blocked). It needs only Node 20 or newer, so the project can be in any language.

## Install

    npm install --save-dev --save-exact @fredericogon/isengard

Pin the exact version, so a new release can't change how a project runs until you upgrade it. For a project that isn't a JavaScript project, install it into a folder of your choice instead and call `node_modules/.bin/isengard` from the project. Sandcastle is a pinned dependency of Isengard, so you don't install it yourself.

To try an unreleased version, build `engine/` from a clone of this repo (`npm install && npm run build`) and install it from that path instead.

## Config

The project's settings live in the committed file `.isengard/config.json`. Every key is optional and unknown keys are rejected:

    {
      "baseBranch": "main",
      "branchPattern": "sandcastle/{feature}/{name}",
      "pipeline": ["implementer", "reviewer"],
      "agents": { "reviewer": { "model": "claude-opus-5-5" } },
      "sandbox": "bwrap",
      "setup": ["npm install"],
      "copyToWorktree": ["node_modules"],
      "maxTickets": 3
    }

`agents` changes a role's agent settings (`provider`, `model`, `effort`, `tools`, `mcpServers`), never its instructions. `sandbox` is one of `bwrap`, `docker`, `podman`, `seatbelt`, `no-sandbox`. Put no secrets in the file. Run records and the live status go to `.isengard/`, which ignores its own contents (see below).

## Credentials

The agent's credentials stay out of the config. Sandcastle only passes into the sandbox the variables declared in the project's gitignored `.sandcastle/.env`, so declare the agent's token there, for Claude Code:

    CLAUDE_CODE_OAUTH_TOKEN=

Fill in the value (generate one with `claude setup-token`), or leave it empty to take it from the same variable in your environment. Gitignore `.sandcastle/.env` and commit a `.sandcastle/.env.example` without the value.

## Records and live status

Isengard writes two files to `.isengard/`, for you and for tools such as Palantír. Both carry a `schemaVersion`.

`runs.jsonl` is append-only, one JSON object per line (schema version 2):

- A `"kind": "run"` line is written as soon as each run ends. It holds the session id, ticket, role, provider, model, start and end time, outcome (`committed`, `no-commits` or `failed`), tokens (`input`, `output`, `cacheRead`, `cacheWrite`), branch and commits. Tokens are the whole run's totals, and `null` when the provider reports none.
- A `"kind": "ticket"` line is written once a ticket's pipeline ends, with the session id, ticket, outcome (`done`, `blocked`, `no-commits` or `failed`) and pull request link (`null` when none was opened).

Lines written by 0.1.0 have no `kind`. Each one describes a run and carries its ticket's outcome. Their token counts are too low, so treat them as unknown.

`status.json` describes the session in progress: session id, start time, Isengard version, process id, `state` (`running` or `ended`), the queue, skipped tickets with their reasons, the ticket at work with each pipeline role's progress, finished tickets, and `updatedAt`. It's replaced atomically on every change and at least every 15 seconds. When the session ends it's marked `ended` and stays until the next session. If `state` is `running` but `updatedAt` has stopped moving, the session was interrupted. A dry run writes neither file.

## Run

    isengard run --dry-run         # list the ready tickets and their branches, change nothing
    isengard run                   # work through the ready tickets
    isengard run --max-tickets 2   # stop after two tickets

Never type a bare `npx isengard`: if the command isn't installed in the project, npx downloads and runs an unrelated npm package that happens to be called `isengard`. Use `npx --no isengard …` (which fails instead of downloading) or a package script.

Run it from the base branch with no uncommitted changes to tracked files. It exits non-zero on a config error or failed preflight check, and zero after a session even if some tickets failed.

Source, design notes and Palantír (a pixel-art viewer for these runs): https://github.com/FredericoGon/palantir

MIT licensed.
