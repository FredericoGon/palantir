# Spec: Antigravity as a second provider

**Status:** ready-for-planner

Idea #68. Decisions behind it: ADR 0012 (a ticket runs on one provider, chosen by the human), ADR 0001 (unforked Sandcastle), ADR 0003 (Isengard is the only writer), ADR 0006 (retros resume the run's session), ADR 0007 (Questions), ADR 0008 (the watch), ADR 0009 (Palantír's actions), and the terms Provider, Primary provider, Run, Ticket, Session and Watch in `CONTEXT.md`.

## Problem Statement

Isengard's roles run on one provider per role, fixed in the project's configuration, and in practice that is Claude Code for everything. A developer who runs tickets often reaches Claude Code's usage limit, and work stops until it resets. A second subscription, such as Google Antigravity, sits beside it unused: switching means editing a committed configuration file before each run, and Isengard gives no view of how much is left on either side.

A prototype of an Antigravity provider exists, but it only works with `"sandbox": "no-sandbox"`, which gives every agent in the project, Claude Code included, the developer's whole machine.

## Solution

A project lists the providers it uses; the first is the primary. With one provider, nothing changes. With two, `isengard run` shows what is left on each and asks which provider each ticket runs on, suggesting an alternating split, so the load is balanced by the developer's choice. The whole ticket (its roles, their retros, and any resume after a Question) stays on the provider it started with. The watch, which has nobody to ask, uses the primary.

Antigravity runs through its own command line, `agy`, unmodified and headless, always inside the `bwrap` sandbox. It uses a sign-in made for Isengard alone with `isengard login antigravity`, kept in Isengard's home and shared read-only with the sandboxes of Antigravity tickets only.

## What was checked

Checked on 2026-12-11 with `agy` 1.5.29 and Sandcastle 0.15.0, in throwaway projects.

- **Terms.** Section 6 of the [Antigravity terms](https://antigravity.google/terms) and the [FAQ](https://antigravity.google/docs/faq) permit running the unmodified CLI headless and calling it from another harness. They forbid using its credentials in other software, using it as a raw model proxy, and sharing or pooling one person's plan between users. A breach can suspend Antigravity access, with an appeal. By default Google may use what is sent for training and staff may review it; a setting turns that off.
- **Sandbox.** With one token file shared read-only, `agy` signed in inside Sandcastle's `bwrap`, ran a real prompt, committed, and reported its session id and tokens. The agent could read the file but not change or delete it, and could not see the rest of the home folder.
- **`agy --sandbox` is not a replacement.** With `--dangerously-skip-permissions`, which Sandcastle always asks for, a command that asks to bypass that sandbox runs on the host unprompted; Google describes this as [intended](https://github.com/google-antigravity/antigravity-cli/issues/36). Without the flag, the project is read-only in headless mode ([open bug](https://github.com/google-antigravity/antigravity-cli/issues/1305)), so an agent cannot commit.
- **Sessions.** A session is one file, `conversations/<id>.db`. Copied into a new sandbox, it resumed.
- **Quota.** `agy usage --json` reports what is left and when it resets for each model group, without running a model. Claude Code has no equivalent command that we found; its stream carries limit events whose content is not documented.
- **Credentials leak across providers by default.** Sandcastle passes everything in `.sandcastle/.env` to every sandbox, so an Antigravity agent would see the Claude Code token unless Isengard blanks it.
- **Renewal.** 70 minutes after signing in, a new sandbox with the same read-only file was still signed in and read a current quota, and the file had not changed. So `agy` does not need to write to the file to keep working. The token's real lifetime was not read (about an hour is usual for Google), and a token expiring in the middle of a ticket was not tested.

## User Stories

### Setting up

1. As a developer, I want to list a project's providers in its configuration, the first being the primary, so that each project says what it may use.
2. As a developer with no provider list, I want everything to work as before, so that upgrading changes nothing.
3. As a developer, I want to change a role's model for each provider separately, so that a model name from one is never sent to the other.
4. As a developer, I want `isengard login antigravity` to make a sign-in just for Isengard, so that my own Antigravity sign-in and my system's password store are never touched.
5. As a developer, I want Isengard to refuse Antigravity with any sandbox other than `bwrap`, saying why, so that no agent gets my whole machine by accident.
6. As a developer, I want a missing `agy` or sign-in to be reported before a ticket starts, with the command that fixes it, so that no ticket fails halfway for that.

### Choosing

7. As a developer with two providers, I want `isengard run` to show what is left on each and ask which one a ticket runs on, so that I balance the load.
8. As a developer starting several tickets, I want a suggested alternating split that I can accept or change ticket by ticket, so that I don't answer the same question many times.
9. As a developer starting one ticket, I want the provider my last ticket did not use to be suggested, so that single runs balance too.
10. As a developer, I want `--provider <name>` or `--provider alternate` to skip the question, so that I can script a run.
11. As a developer with one provider, I want no question, so that nothing gets in the way.
12. As a developer, I want a run with no terminal and no `--provider` to stop and say so when there are two providers, so that a choice is never made silently.
13. As a developer, I want Palantír's Run and Run ready tickets to offer the same choice with the same quotas, so that I don't need a terminal.
14. As a developer, I want `isengard quota` to show the same figures at any time, so that I can decide before starting.
15. As a developer, I want a figure Isengard doesn't know shown as unknown, with the time of the last one it saw, so that I'm not misled.

### Running

16. As a developer, I want a ticket's implementer, reviewer and retros all on the chosen provider, so that a ticket has one clear owner.
17. As a developer, I want a ticket that asked a Question to continue on the provider that asked, so that its session can be resumed.
18. As a developer, I want the watch to use the primary provider for new tickets, so that an unattended run is predictable.
19. As a developer, I want a run that hits its provider's limit to fail and wait for me rather than switch, so that the other limit isn't spent without my knowing.
20. As a developer, I want run records to show the provider, model, tokens, outcome and session of an Antigravity run as they do for Claude Code, so that I can compare them.
21. As a developer, I want each provider's credentials visible only to that provider's agents, so that one can't leak the other's.

## Implementation Decisions

### Configuration (`engine/src/config.ts`, `engine/src/roles.ts`)

- A new optional key, `providers`: a non-empty list whose first entry is the primary. Each entry has a `name` (one of `PROVIDERS`, no repeats) and an optional `agents` object of role settings (`model`, `effort`) for that provider:

      "providers": [
        { "name": "claude-code" },
        { "name": "antigravity", "agents": { "reviewer": { "model": "gemini-4-carbon-high" } } }
      ]

- Without `providers`, configuration works exactly as today, including a role's own `provider`.
- With `providers`, the top-level `agents` settings belong to the primary, and `agents.<role>.provider` is refused, because the list decides it. An entry's own `agents` win over the top-level ones for the primary.
- A role file's front matter holds its Claude Code defaults and stays as it is (ADR 0010). Antigravity's defaults live with its provider: `claude-sonnet-5-5-medium` for the implementer and reviewer, `claude-opus-5-5-medium` for the planner and merger. Accounts differ in the models they have, so a project can change them.
- For any other non-Claude provider, a role with no model in that entry's `agents` is a configuration error.
- `effort` is refused for Antigravity: the level is part of its model names.
- `antigravity` anywhere in the configuration requires `"sandbox": "bwrap"`; anything else is a configuration error that names the reason.

### The provider (`engine/src/antigravity.ts`, `engine/src/agents.ts`)

The prototype is not on the base branch. It is commit `1c3a182`, on the local branch `antigravity-provider` of the developer's machine, and it can be read without switching branches:

    git show 1c3a182:engine/src/antigravity.ts
    git show 1c3a182:engine/test/antigravity.test.ts

Take those two files as the starting point, and nothing else from that branch. If the commit can't be read, ask a Question rather than rewriting the stream format from memory. The provider changes as follows:

- It never passes `--sandbox`; `bwrap` is the sandbox. The option is removed.
- Session storage works with `bwrap`: after a run, the session's `.db` file is copied out to Isengard's home with the sandbox handle's `copyFileOut`, and copied back in with `copyFileIn` before a resume. A failed copy must not fail a finished run: the session is then reported as not resumable, and the retro or resume says so as it does today.
- Tokens are the sum of every step that reports `usage` in the turn, not only `agent_response`: `agy` also spends tokens on `checkpoint` steps. `result.usage` covers the whole conversation, so it is used only when no step reported any.
- A result with status `ERROR` fails the run with its message, so a spent limit is named in the ticket's outcome.

### Sign-in (`engine/src/home.ts`, `engine/src/cli.ts`)

- `isengard login antigravity` creates `<Isengard's home>/antigravity/` (mode 0700) and runs `agy login --no-browser` with that folder as `HOME` and the system's password store turned off (`DBUS_SESSION_BUS_ADDRESS=disabled:`, `XDG_RUNTIME_DIR` unset), attached to the terminal. The developer opens the link and pastes the code. It then prints whether `agy login --status` succeeds.
- Isengard never opens, prints or copies the token file; it only checks that it exists and shares its path.
- `isengard login antigravity --remove` deletes the folder and prints that access can be revoked in the Google account's settings. It does not run `agy logout`: whether that also ends the developer's own Antigravity sign-in was not checked.

### The sandbox (`engine/src/agents.ts`, `engine/src/session.ts`, `engine/src/plan.ts`, `engine/src/merge.ts`)

- `buildSandbox` takes the ticket's provider. For Antigravity it adds one read-only mount, the token file, and blanks `CLAUDE_CODE_OAUTH_TOKEN` and `ANTHROPIC_API_KEY` through the sandbox's own `env`. A sandbox for any other provider never gets that mount.
- When the sandbox is ready, and before the project's `setup` commands, Isengard links the token file to where `agy` looks for it (`~/.gemini/antigravity-cli/antigravity-oauth-token`).
- The token file stays read-only and Isengard does not renew it. `agy` renews its access by itself in each sandbox. If a later version of `agy` needs to save the file, the fix is to renew it on the host before a ticket (`agy usage` in the sign-in folder), never to make it writable in the sandbox.

### Choosing (`engine/src/cli.ts`, `engine/src/session.ts`, new `engine/src/choice.ts`)

- `choice.ts` holds the rules: which tickets need a choice, the suggestion (alternating, starting with the provider that the latest ticket in the records did not use), and parsing of the answer.
- `isengard run [<ticket>] [--provider <name>|alternate]`. With two or more providers, no flag and a terminal, it prints the quotas and the ready tickets with the suggestion. Enter accepts it; a number changes one ticket. The choice is made before the session starts, after readiness is worked out, and covers only the tickets the session will take.
- With no terminal and no flag it exits with code 2 and names the flag.
- A ticket resumed after a Question is never part of the choice: it takes the provider of its last `asked` run record, or the primary when that provider is no longer listed, in which case it starts fresh and the record's `startReason` says why.
- The planner and the merger use the primary.
- `isengard watch` uses the primary for new tickets and never asks.
- Run records already carry `provider` and `model`, so their format does not change.

### Quotas (new `engine/src/quota.ts`)

- `isengard quota [--json]` prints, for each listed provider, its limits: a label, the part left (or unknown), when it resets, and when the figure was read. The JSON carries a `schemaVersion`.
- Antigravity: `agy usage --json`, run on the host in the sign-in folder. The groups come from `command.data.groups`.
- Claude Code: Isengard keeps the last limit event it saw in a run's stream in `<Isengard's home>/quota/claude-code.json`, with its time. Fields it does not recognise are ignored, and a missing percentage is shown as unknown.
- A quota that can't be read never stops a run.

### Palantír (`server.mjs`, `index.html`)

- Projects carry their provider list. When there are two or more, Run and Run ready tickets open a dialog with the quotas (from `isengard quota --json`) and the suggested split in place of the browser's `confirm`, and send the choice, which the server passes as `--provider`. The server accepts only names in the project's list, and `alternate`.
- This changes ADR 0009's rule that Palantír has no fields to override configured values: the provider is the one thing it asks.
- On an Isengard too old for the choice, the buttons work as today.

### Documents

- `engine/README.md`: it gains the sign-in, the `providers` key, the choice and the quotas, with the terms' limits: use only your own account, and turn off training use for private code. It recommends setting AI Credit Overages to "Never", because Isengard can't see that setting and unattended runs could spend credits.

## Testing Decisions

- Each rule is tested through the public entry point used today: configuration through `project-config.test.ts`, runs through `run()` with a fake agent, the command line through its arguments and a fake terminal.
- The provider's parsing is tested with real `agy` output. The prototype's fixtures (in its test file) are kept, and one with a `checkpoint` step is captured from a real run, with ids, paths and account details removed. Tokens summed per step must equal `result.usage` in a conversation's first turn.
- Session copy and resume, the link to the token file, the read-only mount and the blanked Claude variables are tested in a real `bwrap` sandbox with a stand-in `agy` script and a dummy token file. Those tests are skipped where `bwrap` is missing, as the end-to-end test is today.
- Quota parsing uses real `agy usage --json` output with account details removed. The Claude Code limit event's fixture must also be real output, captured during the work; until one is captured, only the "unknown" case is claimed to work.
- Palantír's server is tested with the fake Isengard its tests already use: the choice is passed on, and a provider not in the list is refused.
- By eye: the dialog, the terminal question, and `isengard login antigravity`, which needs a person.

## Out of Scope

- Choosing a provider automatically from quotas, or switching when a limit is reached. That belongs with the model router (#40).
- Different providers for roles of the same ticket when `providers` is used.
- A choice for the planner, the merger or the watch.
- Antigravity in any sandbox other than `bwrap`, and on macOS or Windows.
- Antigravity with a Gemini API key or a Google Cloud project.
- More than one account for a provider.
- Running several tickets at once.

## Release and Upgrades

- It starts after the merger has shipped in 0.10.0, because both change `cli.ts`, `session.ts`, `watch.ts`, `server.mjs` and `index.html`. It ships in the release after that.
- Upgrading changes nothing for a project until it adds `providers`.
- Trial: one small ticket on Antigravity and one on Claude Code in the same session of a throwaway project, then one real ticket in a project whose code may be sent to Google. The trial includes an Antigravity run longer than an hour, to see a token expire in the middle of a ticket, and a retro and an answered Question that resume their sessions.
