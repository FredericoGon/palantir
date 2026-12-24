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

**Status:** ready-for-agent

- [ ] The tests use a stand-in `agy` and a temporary home; no test calls a real provider or touches the real home
- [ ] One test checks the complete arguments, so that dropping any deny rule fails
- [ ] `agy` gets the developer's home, and not Isengard's
- [ ] The first chat makes the copy and passes the note; the second keeps the file as it is, passes no note and says that it continues
- [ ] A copy that fails halfway leaves no file behind, and nothing is started
- [ ] The original conversation is unchanged byte for byte
- [ ] The tests and `npm run check` in `engine/` pass
