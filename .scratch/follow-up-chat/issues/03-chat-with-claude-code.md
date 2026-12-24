# 03: Chat with a finished Claude Code run

**What to build:** `isengard chat <ticket>` opens a read-only copy of a finished run's Claude Code conversation in the developer's terminal. See "The command", "Opening it in Claude Code" and "The note to the agent" in `.scratch/follow-up-chat/spec.md`, and ADR 0021.

- **Choosing:** a numbered list to pick from, even when there is only one; `--role <role>` for that role's latest conversation, never an older one instead; `--conversation <id>` for an exact one of that ticket. The list uses the terminal questions that already exist in `engine/src/choice.ts`.
- **Opening:** first the command prints the role, the time, the model and the approximate size, without asking to confirm. Then it starts `claude` directly, in the project's main folder, with the terminal handed over, and exits with its exit code.
- **Read-only:** `--tools "Read,Grep,Glob"` together with `--strict-mcp-config`. Both are needed.
- **The note:** a fixed text in `engine/src/core/chat.ts`, passed with `--append-system-prompt` together with `--system-prompt-snapshot off`. Without the second, Claude Code ignores the note.
- **Model:** the run's own, or `--model <model>`.
- **Docs:** `engine/README.md` documents the command, and says that a chat is not in Isengard's token totals, and that reopening a copy directly in the provider's program is not read-only.

Covers stories 1, 2, 3, 4, 5, 6, 7, 8 and 12 for Claude Code.

**Blocked by:** 02

**Status:** done

- [x] The tests use a stand-in `claude` on the `PATH` that writes down its arguments and folder; no test calls a real provider
- [x] One test checks the complete arguments, so that dropping any option above fails
- [x] Picking from the list, `--role`, `--conversation` and `--model` each open the right conversation with the right model
- [x] A conversation that can't be opened can't be picked, and `--role` and `--conversation` give its reason
- [x] `--conversation` refuses an id that isn't one of the ticket's
- [x] Without a terminal the command refuses and points to `--list`; nothing is started
- [x] The command exits with the program's exit code
- [x] It opens while a claim is held, and the claim, live status, run records and original conversation are unchanged byte for byte
- [x] The tests and `npm run check` in `engine/` pass

## Comments

- Reused `Terminal` from `engine/src/choice.ts` and `standardTerminal()` from `engine/src/run-command.ts` for interactive picking and opening output, keeping pure picker formatting, answer parsing, selector resolution, the fixed note, and Claude Code argument building in `engine/src/core/chat.ts`.
- When a ticket has conversations but none can be opened, interactive `isengard chat <ticket>` prints the numbered list with each reason and refuses instead of looping on an unpickable prompt.
- Verified `engine/src/cli.ts chat` interactively over a real Linux PTY with a stand-in `claude` on `PATH` (numbered list shown even with 1 run, picking `1`, opening banner printed without confirmation, all 12 arguments passed in the project's main folder, exit code propagated). Interactive trial with the real `claude` CLI is left to ticket 06 as planned.
