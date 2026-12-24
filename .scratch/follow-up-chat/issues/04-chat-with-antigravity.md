# 04: Chat with a finished Antigravity run

**What to build:** `isengard chat` also opens runs made with Antigravity. `agy` can't fork a conversation, so Isengard copies its file, and a second chat with the same run continues the first. See "Opening it in Antigravity" in `.scratch/follow-up-chat/spec.md`, and ADR 0021.

- **The copy** goes from Isengard's home to the developer's own `agy` conversations folder, completely or not at all, and never over an existing file. If a file is there, the command says that it continues an earlier chat.
- **Opening:** `agy --conversation <id> --model <model>`, with the developer's own home and sign-in, not Isengard's.
- **Read-only:** the deny rules in the spec, passed with `--settings` for this start only. `--mode plan` doesn't stop writes, so it must not be used instead.
- **The note** is passed with `--prompt-interactive`, as a first message that asks for a one-line reply. The command says that the conversation is sent as soon as the chat opens. A continued chat gets no note.
- **The list:** Antigravity conversations can now be opened, and `continuesEarlierChat` says whether an earlier chat exists.
- **Docs:** `engine/README.md` explains the one chat per run, and that the conversation is sent on opening.

Covers stories 9 and 10, and stories 1 to 8 for Antigravity.

**Blocked by:** 03

**Status:** done

- [x] The tests use a stand-in `agy` and a temporary home; no test calls a real provider or touches the real home
- [x] One test checks the complete arguments, so that dropping any deny rule fails
- [x] `agy` gets the developer's home, and not Isengard's
- [x] The first chat makes the copy and passes the note; the second keeps the file as it is, passes no note and says that it continues
- [x] A copy that fails halfway leaves no file behind, and nothing is started
- [x] The original conversation is unchanged byte for byte
- [x] The tests and `npm run check` in `engine/` pass

## Comments

- **Atomic non-overwriting copy**: `copyAntigravityConversation` in `engine/src/adapters/chat.ts` writes to a unique temporary file in `~/.gemini/antigravity-cli/conversations/` and places it with `linkSync` (removing the temp file in `finally`). If the copy fails halfway, neither the target nor the temp file remains and `agy` is never started; if the target already exists (or appears concurrently via `EEXIST`), the existing file is never overwritten and the chat continues it without sending the note again.
- **Developer home & sign-in**: `openChat` passes the developer's own environment (`HOME`, `DBUS_SESSION_BUS_ADDRESS`, `XDG_RUNTIME_DIR`), never `antigravityEnv()`, so `agy` uses the developer's own home and sign-in rather than Isengard's.
- **Note & opening banner**: `ANTIGRAVITY_INITIAL_PROMPT` embeds `FOLLOW_UP_CHAT_NOTE` verbatim plus a one-line confirmation request for `--prompt-interactive` on the first chat only. `formatChatOpening` prints that the conversation is sent as soon as the chat opens on a first Antigravity chat, and prints `continues earlier chat` (also noted in `--list` and the picker) on a continued chat.
- **Verification**: Ran `engine/src/cli.ts chat` interactively over a real Linux PTY with a stand-in `agy` for both a first chat (via the picker) and a continued chat (via `--role`), verifying file copy, non-overwrite, byte-for-byte preservation of the original, developer `HOME`, arguments, and banners. Interactive trial with the real `agy` CLI is left to ticket 06 as planned.
