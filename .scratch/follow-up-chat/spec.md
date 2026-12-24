# Spec: Chat with the agent of a finished run

**Status:** planned

Idea #194. It uses the terms Follow-up chat, Run, Run record, Retro, Provider, Role, Ticket, Claim and Live status in `CONTEXT.md`. "Conversation" here means what a provider keeps of one agent's work and can reopen. A run and its retro share one conversation, and so does a run resumed after a Question.

## Problem Statement

When a run ends, a developer often wants to ask its agent something: why it chose this approach, what it tried first, what it left out. The agent's conversation is still on the computer, but reopening it means finding its id in the run records, knowing each provider's own command, and taking care not to continue the original, which Isengard may still resume. In practice nobody does it, and the developer guesses from the diff.

## Solution

`isengard chat <ticket>` opens a **follow-up chat**: the finished run's conversation, reopened in Claude Code or Antigravity in the developer's own terminal, with everything the agent knew. It is always a copy, so Isengard's later work never sees it. The agent can read the project's files but can't change anything.

Palantír gets a **Chat about this run** button in the activity panel. It shows roughly how much the chat will send, then opens the same command in the developer's terminal.

## User Stories

1. As a developer, I want to ask a finished run's agent why it did something, so that I don't have to guess from the diff.
2. As a developer, I want the chat to be a copy, so that nothing I say reaches Isengard's later work on the ticket.
3. As a developer, I want the agent to be unable to change files, run commands or use my connected services, so that asking is always safe.
4. As a developer, I want to pick from the ticket's runs, including failed and older ones, so that I can ask the one I mean.
5. As a developer who knows which role I want, I want to name it, so that I can skip the list.
6. As a developer, I want to see roughly how large the conversation is before I send anything, so that I can decide whether it is worth the quota.
7. As a developer saving quota, I want to choose a cheaper model for the chat, so that a small question costs less.
8. As a developer, I want the agent to know that files may have changed since its run, so that it reads them again instead of trusting its memory.
9. As a developer using two providers, I want this to work for runs on either, so that I don't have to remember which one ran.
10. As a developer who chatted with an Antigravity run before, I want the second chat to continue the first and say so, so that nothing is lost.
11. As a developer, I want to know why a run can't be chatted with, so that I don't try commands that can't work.
12. As a developer, I want to chat while Isengard is working in the project, so that I don't have to wait for it.
13. As a developer watching Palantír, I want a button on the run I'm looking at, so that I don't need the ticket's id or a command.
14. As a developer who has set no terminal, I want to copy the command instead, so that I can paste it where I like.
15. As a developer, I want one terminal setting for logs and chats, so that I set it up once on each computer.
16. As a developer whose terminal setting is in the old form, I want to be told exactly what to change, so that the log button works again quickly.
17. As a developer, I want no other website to be able to open a chat, so that Palantír stays safe to leave running.

## Implementation Decisions

### The command

```
isengard chat <feature>/<NN | plan> [--role <role> | --conversation <id>] [--model <model>]
isengard chat <feature>/<NN | plan> --list [--json]
```

- With neither `--role` nor `--conversation`, it lists the ticket's conversations, newest first, and asks for a number. Each line shows the role, when it ran, how it ended, the provider, the model and the size. One that can't be opened is listed with its reason and can't be picked. The list is shown even when there is only one.
- `--role` takes that role's latest conversation. If that one can't be opened, the command says why; it never falls back to an older one silently.
- `--conversation` takes an exact one, which must be among the ticket's own. Palantír uses it.
- `--list` only reads. It opens nothing, calls no agent and takes no claim.
- Opening a chat needs a real terminal. Without one, the command refuses and points to `--list`.
- Before the agent opens, the command prints the role, the run's time, the model, the size and, for Antigravity, whether an earlier chat is being continued. It asks for no confirmation.
- It hands its terminal to the provider's program, started directly and never through a shell, in the project's main folder, and exits with that program's exit code.
- It takes no claim and leaves the live status and run records alone, so it works during a session or a watch. The chat's tokens are not in Isengard's totals.

### Which conversations are offered

- They come from the ticket's run records in `.isengard/runs.jsonl`, whatever their outcome. Records that share a conversation are shown once, as the latest of them.
- A run record is written after the run's retro has ended, so a listed run is never still in its retro.
- A conversation can't be opened, with a reason, when:
  - the record has no conversation id;
  - its file is gone from this computer (checked through the provider's own `sessionStorage`, as resuming does);
  - its provider is neither `claude-code` nor `antigravity`;
  - the provider's program is not on the `PATH`.
- **Size** comes from the last `Context window:` line that Sandcastle wrote for that attempt, in the retro's log if there was one, otherwise in the run's. A log can hold several attempts, and an attempt's start in the log is slightly later than in the record. So the right attempt is the first one that starts at or after the record's start and before that role's next run on the ticket. With no such line the size is unknown, and is shown as "size unknown". It is always called approximate.

### `--list --json`

```
{ schemaVersion: 1, ticket, working, conversations: [
  { id, role, provider, model, startedAt, endedAt, outcome, size, canOpen, reason, continuesEarlierChat, models } ] }
```

- `size` is a number of tokens or null. `reason` is null when `canOpen` is true.
- `working` is true while a live claim is held in the project.
- `models` holds the choices for that conversation: the run's own model first, then the other models the project's roles use on that provider, then `sonnet` and `haiku` for Claude Code. `--model` accepts any name; the provider refuses one it doesn't know.

### Opening it in Claude Code

`claude --resume <id> --fork-session --model <model>`, with:

- `--tools "Read,Grep,Glob"`, `--strict-mcp-config` and `--disallowedTools "mcp__*"`. **All three are needed.** Without the second, the developer's connected services, such as email, stay available to the agent. Without the third, tools that a plugin registers itself stay available; `--safe-mode` doesn't remove them.
- `--append-system-prompt <note>` and `--system-prompt-snapshot off`. Without the second, Claude Code sends the instructions it recorded during the run and ignores the note.

Each chat gets a new id, so the original is untouched and every chat is separate.

### Opening it in Antigravity

`agy` can't fork, so Isengard makes the copy:

- It copies `<Isengard's home>/sessions/antigravity/<id>.db` to `~/.gemini/antigravity-cli/conversations/<id>.db`, completely or not at all, and never over an existing file. If one is there, an earlier chat exists: it is continued, and the command says so.
- It then starts `agy --conversation <id> --model <model>` with the developer's own home and sign-in, not Isengard's.
- `--settings '{"permissions":{"deny":["write_file(*)","command(*)","mcp(*)","execute_url(*)"]}}'` makes it read-only. It applies to that start only. `--mode plan` must not be used for this: it doesn't stop writes.
- `agy` has no option for extra instructions. The note is passed with `--prompt-interactive`, as a first message that asks for a one-line reply. The conversation is therefore sent when the chat opens, not with the developer's first question. The command says so. A continued chat already has the note, so it is not sent again.

### The note to the agent

A fixed text in the engine, the same for both providers. It says that the run is over; that a developer is asking about it; that this is a copy and nothing said here reaches the ticket; that the agent can read but not write or run anything, whatever it remembers being able to do; and that it is now in the project's main folder, where files may differ from its memory, so it should read them again before describing them.

### Where the code goes

- `engine/src/core/chat.ts`: which conversations are offered, the reasons, the size from log text, the note, and each provider's arguments. No file access.
- `engine/src/adapters/chat.ts`: reads records and logs, copies the Antigravity file, asks in the terminal and starts the program.
- `engine/src/cli.ts` reads the arguments; `engine/README.md` documents the command.

### One terminal setting in Palantír

- In `palantir.config.json`, `terminal` changes from `{log}` to `{command}`. It must be exactly one entry of the list, on its own. Palantír replaces it with the program and its arguments as separate entries, so nothing needs quoting: `["xfce4-terminal", "-x", "{command}"]`.
- For a log it stands for `tail -n +1 -F <path>`. For a chat it stands for the project's own `isengard chat …`. The terminal starts in the project's folder.
- A setting that still has `{log}` counts as a configuration error. Its message says to replace the `tail` part and `{log}` with `"{command}"`. The old form is not kept working, because a program written into the setting can't open a chat.
- A terminal that needs one text or a launch file is reached through the developer's own script, which receives the command as its arguments.
- With no `terminal`, chats get **Copy command** as logs do: `cd '<project>' && ./node_modules/.bin/isengard chat …`, quoted for a shell.

### The button

- **Chat about this run** is in the activity panel, for a run that has a record. It opens that run's conversation. Older attempts, which the panel doesn't show, are reached with the command.
- `GET /chat-list?project=<name>&ticket=<id>` returns the project's own `isengard chat <ticket> --list --json`. The page asks for it when the panel shows a finished run. Each run in `/state` gains `conversation`, its id or null.
- The button is greyed out with the reason while the run or its retro is going, when the conversation can't be opened, and when the project's Isengard is older than this feature.
- Clicking it opens a confirmation with: the approximate size ("about 144,000 tokens are sent with your first message", or "when the chat opens" for Antigravity), a list of models with the run's own selected, whether an earlier chat is continued, and, while Isengard is working in the project, that the chat uses the same quota.
- `POST /chat` with `{ project, ticket, conversation, model? }` opens it. The server asks the project's Isengard for the list again and refuses a conversation or model that isn't in it. The page never sends a command. It uses the same "from Palantír's own page" check as the other actions, and the same way of starting the terminal and reporting its errors as `POST /terminal`.
- `GET /chat-list` refuses the requests that `GET /activity` refuses.
- The demo's button does nothing but say so.

### Decision record

ADR 0021 records that a follow-up chat is a read-only copy that Isengard opens and doesn't record. ADR 0009 no longer says that opening an agent session is left out.

## Testing Decisions

Test what a developer or the page can observe, through the seams the tests already have. No test calls a real provider.

- **The command**, on a temporary project with stand-in `claude` and `agy` programs on the `PATH` that write down their arguments, folder and home. Cover: the pick list, `--role`, `--conversation`, `--model`, a plan, a failed run, runs that share a conversation, each reason a conversation can't be opened, no terminal, the exit code, and that records, status and the original conversation are unchanged byte for byte.
- **Read-only:** one test per provider checks the complete arguments, so that dropping any Claude Code option or any deny rule fails.
- **Antigravity's copy:** first chat, second chat, and a copy that fails halfway.
- **Size:** real logs, scrubbed as `docs/agents/working-on-palantir.md` says, with one attempt, several attempts, a retro, and no size line.
- **The server**, as in `test/terminal.test.mjs` and `test/fix-list.test.mjs`: `{command}` for logs and chats, a path with spaces and quotes, the old `{log}` form, `/chat-list` and `/chat` with every refusal, and requests from another site.
- **Functions cut out of `index.html`:** the button's state and reason, and the confirmation's text.
- **By hand, by a human**, because it needs real sign-ins: one interactive chat with each provider on Linux and on macOS. In each, ask why something was done, then ask the agent to write a file, run a command and use a connected service, and see all three refused. Also chat with a run that ran in a Docker sandbox, and open a second Antigravity chat.

### Already tried

Tried on Linux with Claude Code 2.1.330 and `agy` 1.6.3, with single questions unless it says otherwise:

- both providers answered from the finished run's memory, and the originals were unchanged;
- with the options above, Claude Code had only its three reading tools;
- with the deny rules, `agy` could read but not write a file or run a command. The `mcp` and `execute_url` rules were not tried;
- Claude Code received the note only with `--system-prompt-snapshot off`;
- an interactive `agy` chat, opened with `--conversation`, the deny rules and `--prompt-interactive`, took the note and answered it from memory;
- `xfce4-terminal` started in the right folder and passed on arguments with spaces and quotes intact.

## Out of Scope

- **Changing anything from a chat.** The fixer and a retry are for that.
- **Opening the original conversation**, or carrying what was said into later runs.
- Chatting with a run that is still going.
- Other providers than Claude Code and Antigravity.
- Recording chats, counting their tokens, or deleting the copies. They stay in the provider's own history. Reopening one there, without Isengard, is not read-only; the README says so.
- A chat inside Palantír's page.
- Reopening a conversation on another computer than the one that ran it.

## Release and Upgrades

- The command needs an Isengard release, 0.23.0 if nothing else is released first. Each project gets it by upgrading. Until then its button is greyed out and names the version it needs.
- The `{command}` setting comes with a Palantír update, with no release. On each computer, the developer changes `terminal` in `palantir.config.json` once.

## Further Notes

Suggested order: the `{command}` setting, which depends on nothing; the command with `--list` and Claude Code; Antigravity; the Palantír button; then the release and the trial by hand.
