# Running Isengard on a managed computer

On a managed computer, the organisation may enforce Claude Code's own sandbox, restrict permissions, require a corporate proxy or TLS certificate, or keep agent instructions out of Git. Put machine-specific settings in the gitignored `.isengard/config.local.json` (see [Per-machine settings](../../engine/README.md#per-machine-settings)) and keep the committed `.isengard/config.json` neutral.

Remember that each top-level key in `.isengard/config.local.json` replaces the same key in `.isengard/config.json` as a whole. When you override a list such as `copyToWorktree` or `setup`, include any entries from `config.json` that you still need. Add `.isengard/config.local.json` to `.gitignore` so it is never committed.

## Sandbox nesting and `no-sandbox`

On a machine where `bwrap` is not available (such as macOS) and the organisation forces Claude Code's own sandbox on, that sandbox cannot nest inside `seatbelt`: every agent shell command fails with `sandbox_apply: Operation not permitted` (see [the Docker sandbox guide](docker-sandbox.md)). Switching off the organisation's managed setting is not an option.

If Docker is available, [the Docker sandbox guide](docker-sandbox.md) avoids the nesting problem while keeping agents in a container. When Docker cannot be used, run directly on the host with `"sandbox": "no-sandbox"` in `.isengard/config.local.json`:

```json
{
  "sandbox": "no-sandbox",
  "providers": [{ "name": "claude-code" }]
}
```

Include `"providers": [{ "name": "claude-code" }]` when `.isengard/config.json` lists `antigravity` or `codex`, because both require `"sandbox": "bwrap"`. If the project's top-level `agents` names models or settings for another provider, override `agents` in `.isengard/config.local.json` too, because otherwise Claude Code is given that model.

### What is lost with `no-sandbox`

`no-sandbox` removes Isengard's outer container or OS sandbox. Claude Code's own enforced sandbox can still restrict its shell commands, so an allowed command may still fail when it writes outside the permitted folders. Otherwise, agents run directly on the host with your rights:

- Agents run with your account, files, network access, environment variables and Claude Code sign-in (Isengard skips its `.sandcastle/.env` token check; see [Credentials](../../engine/README.md#credentials)).
- Agents can read any local file or exported variable that you can read, including ignored files outside the worktree.
- A [shared glossary](../../engine/README.md#shared-glossary) is read in place without a read-only mount; only the prompt tells agents not to edit it.
- The [package cache](../../engine/README.md#package-cache) has no effect in `no-sandbox`.

## Claude Code allow rules

With `no-sandbox`, Sandcastle does not pass `--dangerously-skip-permissions` to Claude Code. Because Isengard runs agents unattended with nobody at the terminal to approve prompts, any operation that would otherwise ask for approval is denied automatically. Claude Code allows some operations without a rule — read-only ones and, when its own sandbox is on with automatic approval of sandboxed commands, shell commands that run inside that sandbox.

Add `permissions.allow` rules in Claude Code's settings (your user settings in `~/.claude/settings.json`, the project's `.claude/settings.json`, or a gitignored `.claude/settings.local.json` copied into each worktree via `copyToWorktree` below) covering the operations that would otherwise prompt:

- editing and writing files in the project (and reading any file outside the project that agents must access, such as a shared glossary);
- running the project's shell commands, including `git` commands used to inspect history, stage and commit, and the project's build, format, lint and test commands.

For example:

```json
{
  "permissions": {
    "allow": [
      "Edit(./**)",
      "Bash(git *)",
      "Bash(npm run *)",
      "Bash(npm test)"
    ]
  }
}
```

Claude Code reads files in its working directory without a rule, and `Edit(<path>)` rules also cover the `Write` tool (a `Write(<path>)` rule is never matched); using the bare names `"Read"`, `"Edit"` and `"Write"` would pre-approve every path on the computer, whereas `"Edit(./**)"` stays within the current worktree. A file agents must read outside the project, such as a [shared glossary](../../engine/README.md#shared-glossary), needs its own `Read(...)` rule, where an absolute path starts with two slashes (for example `"Read(//absolute/path/glossary.md)"`).

**If a run ends with `no commits, branch removed`,** check these rules first. When Claude Code denies an agent's edits, the agent has nothing to commit, and Isengard's message doesn't name the cause. Look in the run's log for denied edits, then add `"Edit(./**)"` as above.

Allow rules only prevent unattended approval prompts (they are not a security boundary); any deny rules enforced by the organisation continue to apply. If the organisation enables `allowManagedPermissionRulesOnly`, Claude Code ignores allow rules in user, project and local settings files — the rules must then come from the organisation's managed settings, so ask whoever administers them.

## Typing a token without showing it

`read -rs <NAME>` reads a token without printing it or leaving it in the shell's history. It needs a real terminal tab: in the message box of an app such as Claude Code, there is no terminal to type into. Never paste a token into a chat with an agent. For the analysis token, see [Analysis](../../engine/README.md#analysis).

## Ignored instruction files

A new worktree starts with tracked files only. If your project keeps agent instruction files out of Git (such as `CLAUDE.md`, `CONTEXT.md`, a local lessons file, or `.claude/settings.local.json`), list them in `copyToWorktree` in `.isengard/config.local.json`:

```json
{
  "copyToWorktree": [
    "CLAUDE.md",
    "docs/agents/lessons.md",
    ".claude/settings.local.json"
  ],
  "projectLessons": "inbox"
}
```

- **Verify every path:** Sandcastle skips missing paths in `copyToWorktree` silently without failing the run. Check that each relative path matches a real file or folder from the repository root so agents do not silently run without your instructions.
- **Set `"projectLessons": "inbox"` if the lessons file is copied:** with the default (`"commit"`), a retro may edit the lessons file and try to commit it on the ticket branch. With `"projectLessons": "inbox"`, every retro is told not to edit or commit any project file and reports project lessons to the lesson inbox instead (see [Config](../../engine/README.md#config) and [Retro](../../engine/README.md#retro)).

## Early connectivity check with `setup`

`setup` commands run from the repository root before any agent starts, one at a time and in order. The first failure stops the rest and fails that ticket's run before its agents start or spend tokens; a command that runs several tickets goes on to the next one, which runs `setup` again (see [Config](../../engine/README.md#config)).

On a managed computer behind a proxy, VPN or TLS inspection, add fast probes to `setup` in `.isengard/config.local.json` so network, proxy or certificate failures surface immediately:

- A command that reaches the model's address and checks the answer came from that endpoint, not a proxy block page (a plain `curl -o /dev/null` exits `0` when a proxy completes TLS and returns a `403` block page). Compare the HTTP status (`-w '%{http_code}'`) or response text with what the endpoint returns without credentials (never put a credential in the command), and exit nonzero otherwise — for example `code=$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' https://<model-host>/<probe-path>) && [ "$code" = "<expected-status>" ]` (or match expected response text with `grep -q` if the status alone is not distinct). Run the `curl` once by hand on a working connection to learn the expected value.
- A command that must contact the project's package registry rather than passing from a local cache (for example, `npm install` can succeed from the local npm cache while the registry is unreachable; for npm, use `npm ping` or `npm view <package> version --prefer-online` as the probe and keep `npm install` only as the project's ordinary setup). In other ecosystems, fetch one small package from the registry into a temporary directory and remove it so no untracked files remain in the worktree.

A combined `.isengard/config.local.json` looks like this:

```json
{
  "sandbox": "no-sandbox",
  "providers": [{ "name": "claude-code" }],
  "copyToWorktree": ["CLAUDE.md", "docs/agents/lessons.md"],
  "projectLessons": "inbox",
  "setup": [
    "code=$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' https://<model-host>/<probe-path>) && [ \"$code\" = \"<expected-status>\" ]",
    "npm ping",
    "npm install"
  ]
}
```
