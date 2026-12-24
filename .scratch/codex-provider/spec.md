# Spec: Codex as a third provider

**Status:** planned

Idea #218. Decisions behind it: ADR 0022 (Codex gets its own sign-in, used by one run at a time), ADR 0023 (a provider can be kept in reserve), ADR 0012 (a ticket runs on one provider, chosen by the human), ADR 0014 (low quota pauses, it never switches), ADR 0001 (unforked Sandcastle), and the terms Provider, Primary provider, Reserve provider, Limit, Quota, Run, Ticket and Watch in `CONTEXT.md`.

## Problem Statement

A developer can run a ticket on Claude Code or Antigravity, and sees what is left on each before choosing. A ChatGPT plan includes Codex, OpenAI's coding tool, with a 5-hour and a weekly limit of its own, but Isengard can't use it, so that capacity sits idle while the other two run out.

The suggestion also treats every provider the same. A developer who wants to save one of them has to overrule the suggestion each time.

## Solution

Codex becomes a provider like the other two. The developer signs in once with `isengard login codex` and adds `codex` to a project's `providers`. Then it can be chosen for a ticket in the terminal or in Palantír, with what is left of its 5-hour and weekly limits beside it. The whole ticket stays on Codex: implementer, reviewer, retros, fixes and any resume after a Question.

Codex runs only in the `bwrap` sandbox, with a sign-in made for Isengard alone, and one run at a time uses it across all of the developer's projects. If another project's ticket is using it, a ticket that needs it is refused or skipped at once, and the message names that project.

A project can also mark a provider as reserve. The suggestion then takes turns among the others, and names the reserve provider only when none of the others can take the ticket, saying why. It stays a suggestion: Isengard never switches a ticket by itself.

## What was checked

Checked on 2026-12-24 with `codex-cli` 0.180.0 on Linux, Sandcastle 0.15.0 and a ChatGPT Plus plan.

- **Quota.** `codex app-server`, spoken to over its standard input and output, answers `account/rateLimits/read` with the percentage used, the window (300 and 10080 minutes) and the reset time of both limits, in about a second and without running a model. OpenAI marks `app-server` as experimental. The same figures appear in Codex's session files as `rate_limits`.
- **Sandcastle.** Its `codex(model, options)` provider runs `codex exec --json` with the prompt on standard input, can resume a session, and reads tokens from the stream. It always calls the command `codex`, and by default keeps sessions in the developer's own `~/.codex/sessions`.
- **Sign-in, from [OpenAI's documentation](https://learn.chatgpt.com/docs/auth).** The sign-in is the file `auth.json` in the folder `CODEX_HOME` names, or in the system's password store unless a setting forces the file. Codex renews it while it works.
- **Automation, from [OpenAI's documentation](https://learn.chatgpt.com/docs/auth/ci-cd-auth).** An API key is recommended. A ChatGPT sign-in is described as an advanced exception: a trusted private machine, the renewed file kept, and one job at a time per copy. ADR 0022 says how we read its advice against public repositories.
- **Reviews.** Codex has reviewed code in this project by hand and found real bugs. It has not implemented a ticket.

The first ticket's trial passed on 2026-12-24, in a throwaway project with Sandcastle's real `bwrap` sandbox and a sign-in of its own, on `gpt-6.2-sol`. The output it saved is in `engine/test/fixtures/codex/`.

- **Sandbox and commit.** Codex ran, committed and saved its session. `CODEX_HOME` named the sign-in folder, mounted writable at the same path as on the computer, because Sandcastle's `bwrap` sandbox refuses a mount at any other path. That sandbox already offers the programs on the developer's `PATH`, `codex` and Node included, read-only.
- **Renewal.** Asking `codex app-server` for `account/read` with `refreshToken: true`, inside the sandbox, replaced `auth.json` and changed both tokens. Later runs in new sandboxes, a quota reading outside and the developer's own Codex all still worked, and the developer's own sign-in file was not touched.
- **Resume.** A session copied out, removed from the folder and copied back in was resumed in a new sandbox, and Codex remembered the earlier turn. Nothing appeared in the developer's own `~/.codex/sessions`.
- **Tokens.** A resumed run's `turn.completed` counts the whole session, not just the new turn.
- **Settings.** Codex accepted the three settings under "Sign-in" with `--strict-config`, and refused a misspelt name and an invalid value. It followed `CLAUDE.md` in a project with no `AGENTS.md`. With `CODEX_API_KEY` in the environment it refused to run and said it was logging out. `OPENAI_API_KEY` was not tried, so both are kept from Codex whenever Isengard starts it.
- **Attribution.** Codex added no line of its own to the commit message, and the commit had the developer's git identity.

Not seen in the trial:

- A renewal that Codex started by itself during a run. The one tested was asked for; the access token lasts about 10 days.
- A reached limit, so its form in the stream is unknown.

## User Stories

### Setting up

1. As a developer, I want `isengard login codex` to make a sign-in just for Isengard, so that my own Codex sign-in, settings and conversations are never touched.
2. As a developer, I want `isengard login codex --remove` to delete that sign-in and tell me how to end it in my ChatGPT account, so that I can take the access back.
3. As a developer, I want to add `codex` to a project's `providers`, so that each project says whether it may use it.
4. As a developer, I want Codex to have a default model for every role, which I can change per role, so that adding it takes one line.
5. As a developer, I want Isengard to refuse Codex with any sandbox other than `bwrap`, saying why, so that no agent gets my whole machine by accident.
6. As a developer, I want a missing `codex` command or sign-in reported before a ticket starts, with the command that fixes it, so that no ticket fails halfway for that.
7. As a developer, I want to mark a provider as reserve in a project's configuration, so that it is saved for when I need it.
8. As a developer who changes nothing in the configuration, I want everything to work as before, so that upgrading is safe.

### Choosing

9. As a developer, I want to choose Codex for a ticket in the terminal question, with `--provider codex`, or in Palantír's Run dialog, so that it works like the other providers.
10. As a developer, I want Palantír to call it "Codex (ChatGPT)", so that I recognise the subscription behind it.
11. As a developer, I want to see the percentage left of Codex's 5-hour and weekly limits and when each resets, so that I can decide before starting.
12. As a developer, I want the last known figures with their time while a run is using Codex, so that reading them can't disturb the run.
13. As a developer with a reserve provider, I want the suggestion to take turns among the others, so that the reserve one is saved without my overruling anything.
14. As a developer, I want the reserve provider suggested when none of the others can take the ticket, with the reason, such as "Antigravity and Codex are both low", so that I know why.
15. As a developer, I want a provider that is low, not signed in or in use elsewhere left out of the suggestion when the project has a reserve provider, so that I'm not pointed at one that can't run.
16. As a developer, I want to choose any listed provider whatever the suggestion, so that the decision stays mine.
17. As a developer, I want the terminal and Palantír to make the same suggestion, so that where I start a run doesn't matter.

### Running

18. As a developer, I want a ticket's implementer, reviewer, retros and fixes, and its resume after a Question, all on Codex once it is chosen, so that a ticket has one clear owner.
19. As a developer, I want a ticket that needs Codex while another project's ticket is using it refused or skipped at once, with that project named, so that nothing waits silently.
20. As a developer, I want a ticket to keep Codex until its work ends, so that another project can't take it between two roles.
21. As a developer, I want Codex freed when a run ends, crashes or is stopped, so that I never have to free it by hand.
22. As a developer, I want a watch that found Codex in use to try again at its next check, so that unattended work goes on.
23. As a developer, I want a planner, merger or watch to use Codex when it is a project's primary provider, under the same rules, so that the primary means the same for every provider.
24. As a developer, I want a planner, merger or watch to keep using the primary provider even when that one is in reserve, so that unattended work stays on the provider I trust most.
25. As a developer, I want a ticket paused when Codex is below the project's minimum quota, and a reached limit named as the reason with its reset time, so that Codex behaves like the others.
26. As a developer, I want run records to show the provider, model, tokens, outcome and session of a Codex run, so that I can compare providers.
27. As a developer, I want Codex's sign-in visible only to Codex's agents, and the other providers' credentials hidden from them, so that one can't leak another's.
28. As a developer, I want nothing an agent leaves in Codex's folder to be used outside the sandbox or by the next run, except the sign-in, so that one ticket can't affect my computer or another project.
29. As a developer, I want Codex's commits to follow the same attribution rule as the other providers', so that the history is consistent.
30. As a developer, I want Palantír to say that a follow-up chat isn't available for a Codex run, so that I don't look for it.

## Implementation Decisions

### The trial that comes first

It passed on 2026-12-24; the results are under "What was checked". The first ticket is done by a developer, not an agent, because it needs a person to sign in, and nothing else starts until it passes. In a throwaway project, with a sign-in in a folder of its own:

1. Run Codex in a real `bwrap` sandbox with that folder writable, and make a commit.
2. Force a renewal inside the sandbox, confirm the saved file changed, and confirm that a second sandbox, a quota reading and the developer's own Codex all still work.
3. Resume the session in a new sandbox.
4. Save the output the later tickets need as fixtures: the stream of a run, a session file's `rate_limits`, the reply to `account/rateLimits/read`, and a reached limit if one can be had. Ids, paths and account details are removed first.
5. Note what Codex adds to a commit message, and whether the settings below do what this spec says.

If the renewal had not been saved, or a later run had been refused, ADR 0022 would have been reopened.

### Configuration (`engine/src/config.ts`, new `engine/src/core/codex.ts`)

- `codex` is already in `PROVIDERS`. `codex.ts` holds its defaults, as `antigravity.ts` does: `gpt-6.2-sol` with effort `medium` for the implementer, reviewer, planner, merger and fixer. A small ticket gets no cheaper model.
- A project changes `model` and `effort` per role in the `agents` of the provider's entry. Both are accepted, unlike Antigravity, where the effort is part of the model's name.
- `codex` anywhere in the configuration requires `"sandbox": "bwrap"`, and `agents.<role>.provider` refuses it, as for Antigravity.
- A `providers` entry accepts `"reserve": true`, as in the example below.
- The first entry is still the primary, in reserve or not. Marking every provider as reserve is a configuration error, because the mark would then mean nothing.

```json
"providers": [
  { "name": "claude-code", "reserve": true },
  { "name": "antigravity" },
  { "name": "codex" }
]
```

### Sign-in (`engine/src/login.ts`, `engine/src/home.ts`)

- `isengard login codex` creates `<Isengard's home>/codex/` (mode 0700), writes Isengard's settings there, and runs `codex login` with `CODEX_HOME` set to it, attached to the terminal. It then prints whether `codex login status` succeeds.
- The settings file, `config.toml`, keeps the sign-in in a file, allows only a ChatGPT sign-in, so that an API key in a project's environment is never billed, and makes Codex read `CLAUDE.md` where a project has no `AGENTS.md`:

  ```toml
  cli_auth_credentials_store = "file"
  forced_login_method = "chatgpt"
  project_doc_fallback_filenames = ["CLAUDE.md"]
  ```

- `OPENAI_API_KEY` and `CODEX_API_KEY` are left out of the environment of every `codex` command Isengard starts outside a sandbox, because Codex said it was logging out when it found `CODEX_API_KEY`.
- Isengard never prints `auth.json` or copies it anywhere.
- `--remove` deletes the folder and says where to end the sign-in in the ChatGPT account. Like `isengard login codex` itself, it is refused while a run holds Codex.

### The sandbox (`engine/src/agents.ts`)

- `bwrapOptions` gains a Codex branch. The sign-in folder is mounted writable at the same path as on the computer, which is the only place Sandcastle's `bwrap` sandbox allows, and `CODEX_HOME` names it. The whole folder is needed, because a program that saves a file by replacing it can't do so when only that file is mounted. The `codex` program needs no mount of its own: the sandbox already offers what is on the developer's `PATH`, read-only.
- `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`, `CODEX_API_KEY` and `OPENAI_API_KEY` are blanked. Sandboxes of other providers never get the Codex folder.
- **The folder is cleaned before every use**, in a sandbox or outside one: Isengard deletes everything in it except `auth.json` and writes `config.toml` again. It refuses to go on if `auth.json` is not an ordinary file. An agent can write to this folder, and Codex settings can name commands to run, so a file left there could otherwise run on the developer's computer at the next quota reading. It also keeps one project's sessions from the next project's agents.
- Sessions are copied out to `<Isengard's home>/sessions/codex/` after each role and copied back in before a resume, using Sandcastle's `sessionStorage`. The developer's own `~/.codex` is never read or written. A failed copy doesn't fail a finished run; the session is then reported as not resumable, as for Antigravity.
- `checkProvider` reports a missing program or sign-in, with the command that fixes it.
- A resumed run reports the tokens of the whole session, so the run record gets the difference from the total before it.
- Codex adds no line of its own to commits, so the existing attribution rule needs nothing more.

### One run at a time (new `engine/src/adapters/codex-hold.ts`, `engine/src/session.ts`)

- The hold is a file in Isengard's home, outside the sign-in folder so that no agent can reach it. It is built on the existing claim code (`core/claim.ts`, `adapters/claim-files.ts`) and records the process, the project's folder name and the ticket. A hold whose process is gone is taken over, as a stale claim is.
- A ticket takes the hold before its first role and frees it when its work ends: finished, failed, paused, or waiting for an answer to a Question. The retros count as its work. Two Codex tickets in one session each take it in turn.
- When Codex is held elsewhere, a ticket named on the command line is refused, and in a session or a watch only that ticket is skipped. Either way the reason reads like "Codex is in use by `<project>` (ticket 03)". A watch tries again at its next check.
- Everything else that runs an agent on Codex takes the hold in the same way: `plan.ts`, `merge.ts`, `answer.ts` and `adapters/fix.ts`.
- The hold is private to the developer's computer. The project's name never goes into a commit, a pull request or a committed file.

### Quota (`engine/src/quota.ts`)

- `readQuotas` gains a Codex branch. It starts `codex app-server` in the sign-in folder, sends `initialize`, `initialized` and `account/rateLimits/read`, and stops it after the reply or after 10 seconds. Limits are labelled by their window: "5-hour" and "7-day". Only percentages and reset times are given, because OpenAI reports no token counts.
- A live reading takes the hold for as long as it lasts, because it can renew the sign-in too. A ticket that finds only a reading in the way waits for it to end, which is at most those 10 seconds. The process that holds Codex for a ticket can still read live between two roles, when no agent is running, so the check before each role uses current figures.
- Every live reading, and the last `rate_limits` in the session file after each role, is saved in `<Isengard's home>/quota/codex.json` with its time. While another process holds Codex, those saved figures are shown with that time. A saved figure whose reset has passed is shown as unknown, as for Claude Code.
- A reply that can't be read gives an unknown quota, which never stops a run.
- The trial did not reach a limit, so `core/failure.ts` doesn't recognise one yet: such a run fails with Codex's own message until real output is available.

### The suggestion (`engine/src/choice.ts`)

- With no reserve provider, `suggest` works exactly as today.
- With one, a provider **can take the ticket** when it is signed in, not held by another project, and not below the project's minimum quota, by the same check that pauses a ticket. An unknown quota counts as enough.
- The suggestion takes turns among the providers that are not in reserve and can take the ticket, starting after the one the latest ticket used. If only one can, it gets every ticket.
- If none can, the reserve providers that can take the ticket are suggested, with a reason naming each of the others and what is wrong with it.
- If no provider can take it, the suggestion takes turns among the ones not in reserve, and says that none is available. The existing checks then refuse or skip the ticket.
- `--provider alternate` accepts this suggestion, and the run prints the providers it used and the reason.
- The planner, the merger and the watch don't use the suggestion, so the mark doesn't affect them.

### Palantír (`server.mjs`, `index.html`, `engine/src/overview.ts`)

- `isengard quota --json` gains `suggestion`: the providers to take turns among, in order and starting with the next one, and the reason if there is one. The Run dialog already makes this call, so it uses that order instead of the one in the tickets list. The list is refreshed often and must not wait for quota readings, so it leaves the reserve provider out of its turns but doesn't look at quotas.
- Without `suggestion`, from an older Isengard, the dialog works as today.
- The dialog shows the reason above the choices, and display names: "Claude Code", "Antigravity" and "Codex (ChatGPT)". Commands, settings and run records keep `codex`.
- A Codex figure that isn't live shows when it was read.
- The chat button on a Codex run stays disabled, with "Follow-up chat isn't available for Codex runs yet".

### Documents

- `engine/README.md` gains the sign-in, the `codex` provider, the one-run-at-a-time rule and the `reserve` setting. It says what ADR 0022 says about risk: an agent can read and damage the sign-in, OpenAI recommends an API key for automation, and how to end a sign-in.

## Testing Decisions

- Each rule is tested through the entry point used today: configuration through `project-config.test.ts`, the suggestion through `choice.test.ts`, runs through `run()` with a fake agent, and the command line through its arguments and a fake terminal.
- Parsing of the stream, the quota reply, the session file and a reached limit uses the real output saved in the trial. Without real output, a case is not claimed to work.
- The writable folder, a renewal being kept, the cleaning before each use, the blanked variables, and the absence of the folder from other providers' sandboxes are tested in a real `bwrap` sandbox with a stand-in `codex` script and a dummy `auth.json`. These are skipped where `bwrap` is missing, as today. One test leaves a changed `config.toml` and an extra file behind, and checks that neither survives. Tests that copy sessions keep Isengard's home outside `/tmp`: Sandcastle takes a `/tmp` path for the sandbox's own `/tmp`, so the copy fails.
- The hold is tested with two projects sharing one Isengard home: refused for a named ticket, skipped in a session and in a watch, kept between roles, freed after each way a ticket can end, and taken over when its process is gone.
- The suggestion's tests cover every row of the rules above, and that a configuration without `reserve` gives the same result as before.
- Palantír's server is tested with the fake Isengard its tests already use, with and without `suggestion`.
- By eye: the dialog, the terminal question, and `isengard login codex`, which needs a person.

## Out of Scope

- A reviewer on another provider than the implementer.
- A provider of their own for the planner and the merger (idea #220).
- Switching provider automatically when a limit is reached.
- Follow-up chats with a Codex run.
- Codex in Docker, on macOS or on Windows.
- Codex with an API key, or more than one ChatGPT account.
- Waiting in line for Codex, or several Codex runs at once.
- Token counts for what is left.
- A cheaper Codex model for small tickets.

## Release and Upgrades

- It ships in the next minor release after 0.23.0. Upgrading changes nothing for a project until it adds `codex` or `reserve`.
- An older Isengard refuses a configuration with `reserve`, so every computer that uses the project is upgraded before the setting is committed.
- Trial before the release: one small ticket on Codex in a throwaway project, with a retro and an answered Question that resume their sessions; a second project that is refused while it runs; then one real ticket.
- Codex has only been tried as a reviewer, so a developer looks more closely than usual at the first few tickets it implements.
