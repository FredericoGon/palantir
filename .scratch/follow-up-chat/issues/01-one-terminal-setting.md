# 01: One terminal setting for any command

**What to build:** the `terminal` setting takes `{command}` in place of `{log}`, so that the same setting can later open a chat. For the developer, **Open in terminal** on a log works as before once the setting is changed. See "One terminal setting in Palantír" in `.scratch/follow-up-chat/spec.md`. Only Palantír changes.

- **Setting:** `{command}` is exactly one entry of the list, on its own. Palantír replaces it with the program and its arguments, as separate entries. For a log that is `tail`, `-n`, `+1`, `-F` and the log's path. The program still starts directly, never through a shell, in the project's folder.
- **Old form:** a setting that still has `{log}` is a configuration error. The message says to replace the `tail` part and `{log}` with `"{command}"`, and the panel shows it where the button would be.
- **Shared code:** starting the terminal and reporting its errors becomes one function that takes a program and its arguments, so that ticket 05 can use it for chats. No answer to the page contains the configured command, as today.
- **Docs:** `README.md` explains `{command}`, says that a developer's own script receives the command as its arguments, and shows the tried Linux example in the new form: `["systemd-run", "--user", "--scope", "--quiet", "xfce4-terminal", "-x", "{command}"]`.

Covers stories 15 and 16.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] A log path with spaces and quotes arrives as one argument, unchanged, after `tail -n +1 -F`
- [ ] Entries before and after `{command}` keep their place
- [ ] `{command}` missing, given twice, or inside a longer text is a configuration error, and nothing is started
- [ ] A setting with `{log}` gives the message that says what to change, in `/state` and in the answer of `POST /terminal`
- [ ] Without a `terminal`, **Copy command** works as before
- [ ] `README.md` no longer tells anyone to use `{log}`
- [ ] The tests in `test/terminal.test.mjs` cover all of this, and `npm test` at the root passes
