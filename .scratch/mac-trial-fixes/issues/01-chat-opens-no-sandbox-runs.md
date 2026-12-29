# 01: `isengard chat` opens conversations of `no-sandbox` runs

**Type:** bug

**What to fix:** a follow-up chat can't open any Claude Code conversation of a run made with `"sandbox": "no-sandbox"`, although its file is on the computer.

- **Reproduce:** run a ticket with Claude Code and `"sandbox": "no-sandbox"`, then `isengard chat <ticket> --list`. In a test, use a fake home folder with a session file under the worktree's folder only; no real agent is needed.
- **Expected:** the conversation is listed as one that can be opened, and opening it starts the chat from the project's main folder, as after a sandboxed run.
- **Actual:** every conversation says "the conversation file was not found on this computer".
- **Cause (read from the code):** `sessionFileExists` in `engine/src/adapters/chat.ts` calls Sandcastle's `existsOnHost` with the main project folder. A sandboxed run's session is copied to `~/.claude/projects/<encoded main folder>/<id>.jsonl`. A `no-sandbox` run works directly in the ticket's worktree, so Claude Code saves it under the worktree's encoded path instead, and nothing copies it. Looking there too is not enough: the chat runs `claude --resume <id> --fork-session` from the main folder, and Claude Code only finds sessions saved for the folder it starts in.

The fix, already decided:

- **Finding it:** when a Claude Code session is not under the main folder's path, look it up by its id in the other folders of `~/.claude/projects`. Sandcastle has `findClaudeSessionOnHost` for this. Refuse an id that isn't a plain file name. The worktree itself may be gone by then; the session file stays.
- **Listing changes nothing:** `--list` only reads. It must not copy or create a file.
- **Opening copies:** just before the chat starts, put a copy under the main folder's encoded path, through a temporary file and a rename, and leave the original untouched. Point the copied entries' `cwd` from the worktree to the main folder, as Sandcastle does when it brings a sandboxed session back.
- **Opening again:** if the original is newer than the copy (an answered Question continued the run), refresh the copy. Chats fork the session, so the copy holds nothing of the developer's.
- **Honour `homeDir`:** the lookup and the copy use the same home folder as the rest of `chat.ts`, so tests never touch the real `~/.claude`.
- **Unchanged:** sandboxed runs, Antigravity and Codex conversations, and runs whose session file really is missing.

Update the follow-up chat section of `engine/README.md`.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] A test lists a `no-sandbox` session as one that can be opened and shows that listing created no file. It fails on the old code
- [ ] A test opens it with a fake `claude` program: the copy is under the main folder's path with `cwd` pointing there, and the original is byte for byte the same
- [ ] A test opens it again after the original grew, and the copy has the new entries
- [ ] Tests cover a session found nowhere, and an id containing a path separator
- [ ] The existing chat tests pass unchanged
- [ ] `engine/README.md` describes the behaviour
- [ ] The project's checks pass
