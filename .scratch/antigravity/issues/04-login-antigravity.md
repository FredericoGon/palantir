# 04: `isengard login antigravity`

**What to build:** A sign-in made for Isengard alone (spec, "Sign-in"), in `engine/src/home.ts` and `engine/src/cli.ts`:

- `home.ts` gains the sign-in folder, `<Isengard's home>/antigravity/`, and the token file's path inside it, `<sign-in folder>/.gemini/antigravity-cli/antigravity-oauth-token` (where `agy` keeps it when that folder is its `HOME`). Also one function that gives the environment for running `agy` on the host against that sign-in: `HOME` set to the folder, `DBUS_SESSION_BUS_ADDRESS=disabled:`, `XDG_RUNTIME_DIR` removed. Ticket 06 reuses it for `agy usage`.
- `isengard login antigravity` creates the folder with mode 0700 (and sets 0700 if it exists), runs `agy login --no-browser` attached to the terminal with that environment, then runs `agy login --status` the same way and prints whether it succeeded. The developer opens the link and pastes the code. A missing `agy` is reported with how to install it, before anything is created.
- `isengard login antigravity --remove` deletes the folder and prints that access can be revoked in the Google account's settings. It does not run `agy logout`.
- Isengard never opens, prints or copies the token file; it only checks that it exists and shares its path.
- Any other provider name, or none, prints the usage and exits with code 2. The usage line in `cli.ts` gains the command.

The engine README gains a "Sign-in" part under "Credentials": the command, that it never touches the developer's own Antigravity sign-in or password store, `--remove`, and the terms' limits from the spec ("Documents"): use only your own account; turn off training use for private code; set AI Credit Overages to "Never", because Isengard can't see that setting and unattended runs could spend credits.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] `login antigravity` creates the folder with mode 0700 and runs `agy login --no-browser`, then `agy login --status`, with `HOME` set to it, `DBUS_SESSION_BUS_ADDRESS=disabled:` and no `XDG_RUNTIME_DIR`
- [x] It prints whether the status check succeeded, and exits non-zero when it didn't
- [x] `--remove` deletes the folder, prints the revocation hint and runs no `agy` command
- [x] A missing `agy` is reported with what to do; a wrong provider name prints the usage with exit code 2
- [x] Nothing reads the token file's contents
- [x] The engine README documents the sign-in and the terms' limits above
- [x] Covered by tests through the CLI's arguments with a stand-in `agy` script on `PATH` that records its arguments and environment, and `ISENGARD_HOME` in a temporary folder; `npm run typecheck` and `npm test` pass in `engine/`. A real sign-in is checked by eye in ticket 09.

## Comments

- The token file's place under the sign-in folder follows from `agy` keeping it at `~/.gemini/antigravity-cli/antigravity-oauth-token` (spec, "The sandbox") with `HOME` set to the folder.

- The tests use a stand-in `agy`; no real `agy` output was available here, so the real sign-in is for a human to check in ticket 09 (as the ticket says). The login command checks `agy --version` first to report a missing `agy` before creating the folder.
