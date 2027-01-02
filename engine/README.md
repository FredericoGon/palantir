# Isengard

Isengard runs Sandcastle agents on a project's ready tickets: `isengard run` takes each ticket in the tickets folder (`.scratch/` unless `ticketsDir` says otherwise), runs the pipeline (implementer, then reviewer) in its own sandbox and branch, and opens a pull request for it. An agent that needs a human asks a Question instead. It needs only Node 20 or newer, so the project can be in any language.

## Install

    npm install --save-dev --save-exact @fredericogon/isengard

Pin the exact version, so a new release can't change how a project runs until you upgrade it. For a project that isn't a JavaScript project, install it into a folder of your choice instead and call `node_modules/.bin/isengard` from the project. Sandcastle is a pinned dependency of Isengard, so you don't install it yourself.

To try an unreleased version, build `engine/` from a clone of this repo (`npm install && npm run build`) and install it from that path instead.

## Config

The project's settings live in the committed file `.isengard/config.json`. Every key is optional and unknown keys are rejected:

    {
      "baseBranch": "main",
      "ticketsDir": ".scratch",
      "branchPattern": "sandcastle/{feature}/{name}",
      "pipeline": ["implementer", "reviewer"],
      "agents": { "reviewer": { "model": "claude-opus-5-5" } },
      "sandbox": "bwrap",
      "setup": ["npm install"],
      "copyToWorktree": ["node_modules"],
      "maxTickets": 3,
      "check": ["npm run check"],
      "ticketKey": "PRJ-\\d+",
      "glossary": "../reference-repo/glossary.md",
      "retro": true,
      "projectLessons": "commit",
      "minQuotaPercent": 10,
      "watch": { "intervalMinutes": 5, "maxTicketsPerDay": 10 }
    }

`agents` changes a role's agent settings (`provider`, `model`, `effort`, `tools`, `mcpServers`, and `secondModel` for Antigravity), never its instructions. `sandbox` is one of `bwrap`, `docker`, `podman`, `seatbelt`, `no-sandbox`. `setup` is a list of shell commands run in the sandbox from the repository root before any agent starts, one at a time and in order: each starts after the one before has succeeded, in a shell of its own (a `cd` or a variable does not carry over), and the first failure stops the rest and fails the run, naming the command. `check` (optional) is a non-empty list of non-empty shell command strings, such as `["npm run check"]` or `["cd engine && npm run check", "npm test"]`: the project's check, run in order from the repository root. Anything else (an empty list, a string, a non-string or empty entry) is refused when the config loads, naming `check`. It can be set in `config.local.json` too, which replaces it (see below). Without it nothing changes: Isengard never finds a check by itself. When it is set, the `# Context` of every ticket role's prompt (implementer, reviewer, and any other pipeline role, also after an answer) lists the commands in order, says that Isengard runs them from the repository root before it opens the pull request, and tells the role when to run them. The implementer runs them and makes them pass before finishing. See [Check](#check) for the reviewer's rule. The planner's and the merger's prompts don't mention them (see "Check"). `analysis` (optional) configures commands that send a change to the project's code analyzer (`commands`, optional `env` variable names and optional `unreachableExitCode`), run by Isengard in a separate sandbox with no agent after `check` and never by agents themselves. It can be set in `config.local.json` too, which replaces the whole `analysis` key. Without it nothing changes, and projects that opt in must upgrade Isengard on every machine before committing `analysis` because older versions reject unknown keys (see [Analysis](#analysis)). `retro` (a boolean, default `true`) turns the retro on or off (see below). `projectLessons` (`"commit"`, the default, or `"inbox"`) says where retros' project lessons go: with `commit` a retro may commit them into the project's guidance on the ticket branch; with `inbox` every retro (pipeline roles, check and analysis fix-ups, the planner, the merger and the fixer) is told not to edit or commit any project file and only to report project lessons, and each one goes to the lesson inbox. Any other value is refused when the config loads, naming `projectLessons` and both values (see below). `minQuotaPercent` (a number from 0 to 100, default `10`) sets the minimum remaining quota percentage required before starting a ticket; `0` turns the check off (see "Quota"). `watch` (both values optional, positive integers, the defaults shown) configures `isengard watch` (see below). Put no secrets in the file. Run records and the live status go to `.isengard/`, which ignores its own contents (see below).

### Per-machine settings

An optional `.isengard/config.local.json` holds settings for one machine, for example a Mac that runs `docker` with Claude Code only, while another machine runs `bwrap` with Antigravity too. It has the same keys as `config.json`; each top-level key in it replaces the same key in `config.json` as a whole (`providers`, `agents` and `analysis` are not merged entry by entry). The merged result is validated as one configuration, and errors name the file they came from when it is not valid JSON. Add `.isengard/config.local.json` to the project's `.gitignore`, so it is never committed.

To set up the Docker sandbox, follow the guide: https://github.com/FredericoGon/palantir/blob/main/docs/agents/docker-sandbox.md

On a managed computer where the organisation enforces Claude Code's sandbox and permissions, follow the guide: https://github.com/FredericoGon/palantir/blob/main/docs/agents/managed-computer.md

### Package cache

Add `"packageCache": true` to `.isengard/config.json` to reuse packages downloaded by the project's `setup` and check. `packageCache` is an optional boolean and defaults to `false`. A value in `.isengard/config.local.json` overrides the project setting on that machine. The package cache works with `bwrap` and Docker. In other sandboxes, Isengard logs that the setting has no effect and continues. If there are neither `setup` commands nor a check to run for the fill, Isengard logs that there is nothing to fill and continues.

The package cache ships in a minor Isengard release. Before adding the key, upgrade Isengard on every machine that runs the project because older versions reject the key. Docker images built from the template already include `tar` and need no rebuild for this release.

When a session needs a sandbox, Isengard fills the package cache if there is no usable copy or its fingerprint has changed, subject to the retry rules below. It uses the last fetched `origin/<base>` or the local base branch if there is no `origin`. In projects with feature branches, `<base>` is the project's own base branch. Isengard reads the `setup` and `check` commands from the config committed on that base, then applies `.isengard/config.local.json`. Put any commands the fill needs in one of those files.

The fingerprint includes those commands, the sandbox name, the package cache format version, and the paths and Git blob IDs of package manifests, lockfiles and related package configuration files anywhere on that base. A rename or any content change to one of those files can trigger a fill, including a change to the version field in `package.json`.

Isengard logs why it is filling and runs `setup` and then the check from the base commit in a fresh sandbox with no agent. The first fill and later refills can delay the start of work by several minutes. A failed `setup` command fails the fill. If a check command fails, Isengard still runs the remaining check commands and warns that the package cache may be incomplete.

The fill keeps only these folders relative to the sandbox's home:

| Tool   | Folders                                             |
| ------ | --------------------------------------------------- |
| uv     | `.cache/uv`                                         |
| Maven  | `.m2/repository`, `.m2/wrapper`                     |
| Gradle | `.gradle/caches/modules-2`, `.gradle/wrapper/dists` |
| npm    | `.npm/_cacache`                                     |

Custom download locations and settings or sign-in files outside those folders are excluded. Missing folders and symbolic links to download folders are skipped. Gradle's `*.lock` files and `gc.properties` are left out. Maven version folders whose `_remote.repositories` file lists no remote repository are excluded, which keeps out artifacts installed locally with `mvn install`. The total limit is 2 GB per project, measured before packing.

Isengard keeps the archives and fill state in the project folder at `.isengard/package-cache/`, which is ignored by Git. Each sandbox unpacks the read-only archives into its own private home before `setup`. Changes to that copy disappear when the sandbox closes. If an archive cannot be unpacked, Isengard warns and the sandbox downloads what it needs for that tool.

If a fill fails, Isengard warns with the reason and continues with the previous package cache if available. Otherwise the sandbox downloads what it needs. Once Isengard records a failure, it skips further attempts with the same fingerprint. To retry sooner, delete the project's entire `.isengard/package-cache/` folder, including its recorded failure. The next eligible session that needs a sandbox fills it again. Deleting the folder also lets you refill a package cache that may be incomplete after a failed check.

### Docker checks

With `"sandbox": "docker"`, `run`, `answer`, `plan`, `merge`, `fix` and `watch` check Docker once an agent is about to start, before any branch is cut, agent started or record written. They stop at the first problem, with a message that says what is missing and how to fix it:

1. **The engine answers** (`docker info`). Otherwise: start Docker.
2. **The image exists.** Its name is Sandcastle's: `sandcastle:` plus the project's folder name. Otherwise the message gives the build command with that name: `docker build --build-arg AGENT_UID=$(id -u) --build-arg AGENT_GID=$(id -g) -t <image> .sandcastle`.
3. **The image was built for this user.** The numeric user of the image's configuration must be your user ID, as Sandcastle checks it (an image with no user or a non-numeric one passes). Otherwise: the same build command.
4. **A Claude Code token is set**, when a `claude-code` ticket is about to run. `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY` must be declared in `.sandcastle/.env`, with a value there or, left empty there, in your environment (see "Credentials"). The message names the file and the two variables, never a value.
5. **The shared glossary reaches the container**, when `glossary` is set (see "Shared glossary"): a short-lived container from the project's image mounts the file read-only through `--mount type=bind` and checks that it arrives as a regular file. Otherwise the message names the full path and says to share its folder with Docker or move the file into a shared folder. Projects without `glossary` and other sandboxes start no extra container.

Each Docker command has a 10-second timeout, and one that takes longer counts as the engine not answering. The command then stops with the message: no ticket is marked failed and no run record is written. The checks look only at what is there; whether the token still works is not tried. A dry run, a run with nothing to do and a merge that needs neither an agent nor a check (up to date, or a clean plan) run no Docker command, and neither does any other sandbox. A merge that runs `check` without an agent runs checks 1–3 only (no token or glossary check); if the merger is needed later after a failed check, checks 4 and 5 run before it starts.

`isengard answer` still records the answer (the commit on the ticket branch and the answer record), then prints "The answer is recorded but nothing was started:" with the message, as it does when the wrong branch is checked out; nothing resumes. There is no need to answer again: once Docker is ready, `isengard run` (or `isengard plan`, `merge` or `fix`, as for any held resume) picks the ticket up. A watch keeps running: its check prints "Docker is not ready, nothing started until the next check:" with the message and starts nothing. The tickets don't count as attempted: no ticket or run record is written and the day's count of started tickets does not grow, so the next check, once Docker is ready, starts them.

### Providers

The optional `providers` key lists the providers the project uses; the first is the primary:

    "providers": [
      { "name": "claude-code" },
      { "name": "antigravity", "agents": { "reviewer": { "model": "gemini-4-carbon-high" } } },
      { "name": "codex", "agents": { "implementer": { "effort": "high" } } }
    ]

- It is a non-empty list. Each entry has a `name` (one of `claude-code`, `codex`, `copilot`, `cursor`, `opencode`, `pi`, `antigravity`; no repeats), an optional `agents` object of per-role settings (`model`, `effort`, and for Antigravity `secondModel`) and an optional boolean `reserve` (default `false`). Unknown keys are refused.
- Without `providers`, configuration works as before, including a role's own `provider` — except `agents.<role>.provider` refuses `"antigravity"` and `"codex"`, because a ticket runs on one provider and they are chosen with the `providers` list. With `providers`, the top-level `agents` settings belong to the primary, an entry's own `agents` win over them, and `agents.<role>.provider` is refused, because the list decides it.
- A project's model for one provider never reaches another. Claude Code's defaults come from the role files. Antigravity's are `claude-sonnet-5-5-medium` for the implementer and reviewer and `claude-opus-5-5-medium` for the planner, merger and fixer; accounts differ in the models they have, so change them in the entry's `agents`. Each built-in Antigravity role also resolves a default **second model** from Antigravity's other model group (Gemini vs. Claude and GPT): `gemini-4-neon-high` when the usual model is in the Claude and GPT group, `claude-sonnet-5-5-medium` for the implementer and reviewer when the usual model is in the Gemini group, and `claude-opus-5-5-medium` for the planner, fixer and merger when the usual model is in the Gemini group. A usual model with no known group, or a role with no default, has no default second model. Codex's defaults are `gpt-6.2-sol` with effort `medium` for the implementer, reviewer, planner, merger and fixer, with no smaller model for small tickets; change `model`, `effort` or both per role in the entry's `agents` (and in top-level `agents` when Codex is the primary).
- The planner's, the fixer's and the merger's settings are resolved for every listed provider (set `model` and `effort` in that entry's `agents`, and in top-level `agents` for the primary). For any other provider (`copilot`, `cursor`, `opencode`, `pi`), every pipeline role needs a `model` in that entry's `agents`, and so do the planner and the merger when it is the primary; a missing one is a configuration error naming the role and the entry. A non-primary provider with no default merger model and no `merger` setting in its entry's `agents` is no configuration error: the merger passes it over when it chooses a provider, and refuses it with that reason when `--provider` names it. A non-primary provider with no default planner model and no `planner` setting in its entry's `agents` does not make the configuration invalid when loading the ticket pipeline — it simply has no planner entry (note that `isengard plan` loads the `planner`, `reviewer` pipeline, so it needs a `planner` model on every listed provider). Likewise, a provider with no default fixer model and no `fixer` setting in its entry's `agents` does not make the configuration invalid: it simply has no fixer model, and a fix that needs that provider is refused, naming the setting to add.
- `secondModel` is valid only for Antigravity (in the `antigravity` entry's `agents.<role>`, and in top-level `agents.<role>` when Antigravity is the primary; the entry wins over top-level): a non-empty model name from the other Antigravity model group, or `false` to leave the role with no second model. A model name with no known Antigravity model group, a model in the same group as the role's usual model, any other value type, or setting `secondModel` on another provider is refused when the config loads.
- `effort` is refused for Antigravity: the level is part of its model names.
- `antigravity` or `codex` anywhere in the configuration requires `"sandbox": "bwrap"` (the default). Other sandboxes would give the agent the whole machine or let it out of the project.
- `tools` and `mcpServers` stay Claude Code only.

### Reserve providers

Any entry in `providers` may set `"reserve": true` to keep that provider for last:

    "providers": [
      { "name": "claude-code", "reserve": true },
      { "name": "antigravity" },
      { "name": "codex" }
    ]

- `reserve` must be a boolean (default `false`). Marking every listed provider as reserve is refused when the config loads, because at least one provider must not be in reserve. Without `reserve`, nothing changes.
- **Suggestions:** when any provider is marked `reserve`, Isengard's suggestion (in `isengard run`, `isengard run --provider alternate`, `isengard run --dry-run`, `isengard plan`, `isengard plan --provider alternate`, and `isengard quota --json`) takes turns among the non-reserve providers that can take the ticket or plan — signed in (for Claude Code, a token it can use; see "Credentials"; with `docker` that is left to the Docker checks), not held by another project and not below `minQuotaPercent` (checked against the starting role's model: the planner's for a plan; on Antigravity, the provider counts as available while either the starting role's usual model or its second model can run, reporting both reasons only when both are low), with an unknown quota counting as enough — starting after the provider the latest ticket or plan used (plans and tickets take turns together). If only one non-reserve provider can take it, that provider is suggested each time. Only when none of the non-reserve providers can take it does Isengard suggest the available reserve providers, printing a reason that names each non-reserve provider and why it could not run (`Suggesting reserve: ...`). If no provider can take it, the suggestion cycles the non-reserve providers and says `No provider is available: ...`, and the usual checks then skip or refuse the ticket or refuse the plan. `isengard tickets` does not read quotas, so its ready tickets simply take turns among the non-reserve providers.
- **Manual choice:** `reserve` shapes the suggestion only — Isengard never switches a ticket's or a plan's provider by itself. You can still choose any listed provider (including a reserve provider) at the terminal prompt, with `--provider <name>`, or in Palantír (in its Run and Plan dialogs). A ticket or plan resumed after a Question or continued from a pause stays on its recorded provider even if that provider is in reserve.
- **Primary provider:** the first entry in `providers` is still the primary provider whether or not it has `"reserve": true`. Work that nobody is asked about — the watch (`isengard watch`, for new tickets) — keeps using the primary provider even when the primary is in reserve. The merger (`isengard merge`) does not: when it needs an agent it takes the first provider that can run, with reserve providers last (see [Merge](#merge)), so a reserve primary is spent only when nothing else can run.
- **Upgrading:** older versions of Isengard reject unknown keys in `providers` entries, including `reserve`. Upgrade Isengard on every machine that uses the project before committing `"reserve": true` in `.isengard/config.json`.

### Commit line

Isengard starts each Claude Code agent with `--settings` carrying `Co-Authored-By: Claude <noreply@anthropic.com>` as the commit line, so commits credit Claude without naming the model. To change it, set your own preference in `.claude/settings.json` on the base branch: `"attribution": {"commit": "..."}` (an empty string hides the line), `"attribution": false`, or the older boolean `includeCoAuthoredBy`. Isengard then leaves its flag out and Claude Code follows your file. Other providers are unaffected.

### Feature branches

`featureBranch` (optional) is a branch name pattern such as `"feature/{feature}"`, for a project that collects each feature on a branch of its own, which reaches `baseBranch` in one pull request at the end. `{feature}` stands for the feature's folder name under the tickets folder. Set it in the committed `config.json`, so every machine and every feature has it. Without it nothing changes.

The pattern is refused when the config loads, naming `featureBranch`, when it holds `{feature}` other than exactly once; when its branches can't exist in Git next to the base branch or the ticket and plan branches, because one would be a folder of the other (`sandcastle/{feature}` clashes with the default `branchPattern`, `sandcastle/{feature}/{name}`); and when it also matches the base branch or a ticket branch, as `{feature}` does.

With it, `isengard tickets`, `run` and `plan` work on the feature whose branch is checked out in the project folder, and the feature branch takes the place of `baseBranch`: ticket and plan branches are cut from it, their pull requests go to it, and a blocker counts as done once it is `done` there. `tickets` lists only that feature, and `run` takes only its tickets. Each command refuses before anything is started, claimed or recorded, printing the command to run:

- when the checked-out branch is not a feature branch and the command names no feature (`tickets`, `run`): how to check one out (`git switch feature/<feature>`) and how to create one;
- when `run <feature>/<NN>` or `plan <feature>` names a feature whose branch is missing, here and on `origin`: `git switch -c feature/csv-export --no-track origin/main`, then `git push -u origin feature/csv-export` (without `--no-track`, Git would make the branch follow `origin/main`);
- when that branch exists but isn't checked out here: `git switch feature/csv-export` (after `git fetch origin`, when the branch is only on `origin`), or the path of the worktree that has it checked out;
- when `origin` answers and has no feature branch (`run` and `plan`): `git push -u origin feature/csv-export`. When `origin` can't be reached, `run` warns and carries on as without the setting.

For the full workflow, see [One pull request per feature](#one-pull-request-per-feature).

### The tickets folder

`ticketsDir` (optional, default `".scratch"`) is the folder, relative to the project root, that holds one folder per feature: `<feature>/spec.md` and `<feature>/issues/<NN>-<slug>.md`. A project that keeps its specs and tickets elsewhere, such as `"docs/tickets"`, sets it once and every command finds them there. Prompts, messages, pull request texts and the `ticketPath` in run records name that folder, and so do `specPath` and `path` in `isengard tickets --json`. `config.local.json` replaces the committed value, as it does every other key. Only the top folder changes: the layout below it stays the same.

The folder is always inside the project, because agents tick a ticket's boxes and commit it on their own branch together with the code. These values are refused when the config loads, with a message that says why:

- an empty string or a value that is not a string;
- an absolute path, a path with a `..` part, an empty part (`a//b`) or an inner `.` part (`a/./b`), a backslash or a control character;
- the project folder itself (`.` or `./`);
- `.git` or `.isengard`, or a folder inside either.

`./docs/tickets/` means the same as `docs/tickets`; Isengard keeps the short form, so every path it writes has one spelling. The config load does not check that the folder exists: a project with no folder has no features. The folder must be committed, not ignored by Git, and must not be a symbolic link; Isengard does not check this.

Palantír applies the same rules when it opens a spec or ticket: it reads `ticketsDir` from the project's `.isengard/config.json`, with `config.local.json` on top, and serves Markdown files from that folder only. When Isengard would refuse the value, or a config file can't be read, isn't valid JSON or isn't an object, Palantír shows an error and serves nothing. It never falls back to `.scratch/`.

Every machine that runs the project needs a version of Isengard that knows the key, because older versions refuse it as an unknown key.

To move a project that already has tickets: finish or merge what is running, move the folder and set the key in one commit, then start again. A ticket branch cut before the move still has its ticket at the old path, and records written before the move keep their old paths.

### Ticket keys

`ticketKey` (optional) is a regular expression, as a non-empty string, for a project whose pull request titles start with a ticket key, such as `"PRJ-\\d+"` (JSON needs the backslash doubled). The key comes from the feature's folder name under the tickets folder: the first match of the pattern, ignoring case, written in capitals. The feature `prj-123-export` gives `PRJ-123`. A value that is not a non-empty string, an invalid expression, or one that matches empty text is refused when the config loads, naming `ticketKey`.

With a key, every pull request title Isengard opens starts with it, in place of the feature name: `<key>: <ticket title>`, such as `PRJ-123: 01: Export as CSV`, for the normal pull request and the `check-failed` draft, and `<key>: <feature>: tickets` for a plan. When the pattern does not match the feature name, the titles stay as without the key and Isengard prints one warning for the ticket, naming the pattern and the feature. Without `ticketKey`, titles are `<feature>: <ticket title>` and `<feature>: tickets`.

With a key, the `# Context` of every role's prompt (pipeline roles, check fix-ups, the planner, the merger and the fixer, also after an answer) tells the agent to start every commit message on the branch with `<key>: `, retro commits included, and the commit that `isengard answer` makes is `<key>: Answer question <n> on <id>`. After each role and its retro, Isengard prints one warning naming the new commits (short sha and subject) whose message does not start with `<key>: `. Merge commits are left out, and so are commits the merger or the fixer brought in from the base. The warning never changes a commit or the ticket's outcome: reword the commits before merging. When the pattern does not match, or without `ticketKey`, prompts and commit messages stay as they are.

### Shared glossary

`glossary` (optional) is a non-empty string naming one shared glossary file, for example `"../reference-repo/glossary.md"`. A relative path starts at the project folder where the command runs, never at a ticket's worktree or at a watch's own checkout (`.isengard/base/`); an absolute path works too (and suits `.isengard/config.local.json`), and `~` is not expanded. `config.local.json` replaces it, as it does every other key. A wrong type or an empty string is refused when the config loads, naming `glossary`. Loading the config does not check that the file exists, so commands that start no agent keep working without it.

Before `run`, `plan`, `merge`, `fix`, `answer` or `watch` starts any agent (with every sandbox, and before the Docker checks), it checks that `glossary` leads to a regular file that can be read. If the file is missing, is a folder or cannot be read, the message gives the path as written in the config, the full path it led to, and the two fixes: get the file there, or set `glossary` in `.isengard/config.local.json`. With `"sandbox": "docker"`, right after the Docker checks, Isengard also runs a short-lived container from the project's image with the file mounted read-only through `--mount type=bind` to check that it arrives as a regular file (where Docker runs in a VM that shares only some folders, `-v` otherwise puts an empty folder in its place without an error); when it cannot, the message names the full path and says to share its folder with Docker or move the file into a shared folder. Other sandboxes and projects without `glossary` start no extra container.

Each command reacts to a missing or invisible glossary as it does when Docker is not ready: `run`, `plan`, `merge` and `fix` stop before any agent starts, any branch is cut or any run record is written; `answer` still records the answer (the commit and the answer record) and prints "The answer is recorded but nothing was started:" with the message; and `watch` keeps running, prints "The shared glossary is not ready, nothing started until the next check:" with the message, starts nothing, counts no ticket as attempted, and starts the tickets at its next check once the file is ready. A dry run, a run with nothing to do and a merge that needs no merger skip both checks.

With `bwrap`, `docker`, `podman` and `seatbelt`, Isengard resolves links in the path and mounts that one file read-only into every agent's sandbox (pipeline roles, planner, merger and fixer): at the same full path as on the host with `bwrap` and `seatbelt` (keeping Antigravity's mounts in `bwrap`), and at `/home/agent/shared-glossary.md` with `docker` and `podman`, whatever its name on the host. Agents see the file as it is on disk, uncommitted edits included, and nothing else from the other repo. With `no-sandbox` there is no mount: agents read the file directly, and only the prompt tells them not to edit it.

When `glossary` is set, the `# Context` of every role's prompt (pipeline roles, planner, merger and fixer, and a run that continues after an answer) names the glossary's path as the agent sees it in its sandbox (`/home/agent/shared-glossary.md` with `docker` and `podman`, the resolved host path with `bwrap`, `seatbelt` and `no-sandbox`) and tells the role to use its vocabulary, to search it when it is long rather than read all of it, that the project's own `CONTEXT.md` wins where the two disagree, never to edit the glossary or write its path in a file, commit message or pull request, and to ask a Question only when it contradicts the ticket and a wrong guess would be costly. Without `glossary`, prompts and sandboxes stay unchanged.

With `glossary` set, every role's retro prompt also asks it to report any term that is missing, unclear, or at odds with `CONTEXT.md` or the ticket as a `glossary-suggestion` finding (the summary names the term; the detail gives the proposed wording and why; never written into the project, and not a verdict for a failed command). Glossary suggestions always go to the lesson inbox under Isengard's home (`lessons/inbox/`), whatever `projectLessons` says and whether or not the retro committed. Without `glossary`, the retro prompt stays unchanged, and a `glossary-suggestion` reported anyway is accepted and goes to the inbox.

### Roles

Roles are Markdown files shipped in the package, in `roles/` next to `dist/`: `fixer.md`, `implementer.md`, `merger.md`, `planner.md` and `reviewer.md`. The merger (Opus, medium effort) resolves conflicts when merging the base branch into a ticket's branch, fixes a project check that a clean merge broke, or brings a branch up to date in a project with no `check`; it is never part of a `pipeline` (a config that lists it is refused) and runs only through `isengard merge`. The fixer (Opus, medium effort for Claude Code; `agents.fixer` settings, per provider, win) acts on a developer's review of a ticket's pull request; it is never part of a `pipeline` either (a config that lists it is refused) and runs only through `isengard fix`. It ends its reply with its report as JSON inside a `<fix-report>` tag, one entry per label. The available roles are the files there. Each starts with front matter holding the role's default `provider`, `model`, an optional `small-model` (used on a small ticket; see "Ticket size"; an empty one is refused) and an optional `effort` (no other key is allowed; a project's `agents` settings win over them), then a `# Role: <name>` title and exactly these sections in this order: `## Purpose`, `## Inputs`, `## Steps`, `## Must never`, `## Done when`, `## When to ask a Question`. A line holding only `{{include <name>}}` is replaced by `roles/shared/<name>.md`, one level deep; `shared/` also holds `retro.md`, the retro text, and `spec-checklist.md`, the spec checklist that the planner includes. In a project that installed Isengard, the checklist is at `node_modules/@fredericogon/isengard/roles/shared/spec-checklist.md`, where Flow 1 can read it. Isengard checks every role file when it loads the configuration and fails naming the file and the problem if one is malformed.

## Credentials

The agent's credentials stay out of the config. Sandcastle only passes into the sandbox the variables declared in the project's gitignored `.sandcastle/.env`, so declare the agent's token there, for Claude Code:

    CLAUDE_CODE_OAUTH_TOKEN=

Fill in the value (generate one with `claude setup-token`), or leave it empty to take it from the same variable in your environment. Gitignore `.sandcastle/.env` and commit a `.sandcastle/.env.example` without the value.

Without a token, a run, plan, merge or fix on Claude Code is refused before anything starts: no branch is cut, no agent starts and no record is written. The message names `.sandcastle/.env`, `CLAUDE_CODE_OAUTH_TOKEN` and `ANTHROPIC_API_KEY`, never a value. Either variable is enough, declared in `.sandcastle/.env` with a value there or, left empty there, in your environment. A token that is only in your environment doesn't count, because Sandcastle doesn't pass it on. Whether the token still works is not tried. By sandbox:

- **`bwrap`, `podman` and `seatbelt`:** the check above. Claude Code's other sign-ins pass too, when declared the same way: `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX` or `CLAUDE_CODE_USE_FOUNDRY`.
- **`docker`:** the token is checked last, after the engine and the image (see "Docker checks").
- **`no-sandbox`:** nothing is checked, because the agent runs with your own environment and Claude Code sign-in.

`isengard answer` still records the answer, then says that nothing was started and why. In a watch, each check prints the message and starts nothing.

### Sign-in

For Antigravity, run:

    isengard login antigravity

It makes a sign-in just for Isengard, kept under `~/.isengard/antigravity/` (or `$ISENGARD_HOME/antigravity/`). It runs `agy login --no-browser` there: open the link, paste the code, and Isengard then prints whether `agy login --status` succeeded. It never touches your own Antigravity sign-in or your system's password store, and it never reads or prints the token file.

`isengard login antigravity --remove` deletes that folder. It does not run `agy logout`; revoke access in your Google account's settings.

For Codex, run:

    isengard login codex

It takes the Codex hold (see "The Codex sandbox"), checks that `codex` is on your `PATH`, creates `~/.isengard/codex/` (or `$ISENGARD_HOME/codex/`, mode `0700`), removes anything there except an ordinary `auth.json` and writes Isengard's `config.toml` (forcing a file-backed ChatGPT sign-in and `CLAUDE.md` as a fallback when a project has no `AGENTS.md`). It then runs `codex login` attached to your terminal with `CODEX_HOME` set to that folder and `OPENAI_API_KEY` and `CODEX_API_KEY` left out of the environment, checks `codex login status`, and prints whether the sign-in succeeded. Finish the sign-in in that window: a command Codex suggests there, such as `codex login --device-auth`, would sign in your own Codex, not Isengard's, and Isengard says so first. It never touches your own `~/.codex` sign-in, settings or sessions, never uses the system's password store, and never prints or copies `auth.json`.

`isengard login codex --remove` deletes that folder (taking the Codex hold first, so it refuses while a Codex run is active) without touching your own `~/.codex`. Deleting the local folder does not end the session on OpenAI's side: to end the sign-in from your ChatGPT account, sign out of active sessions in ChatGPT's account security settings.

### The shell in `bwrap`

`bwrap` starts with an empty environment, where Claude Code would pick zsh if the machine has it. Isengard sets `CLAUDE_CODE_SHELL=/bin/bash` in a Claude Code agent's `bwrap` sandbox, so its commands run in bash. This wins over a `CLAUDE_CODE_SHELL` in `.sandcastle/.env`. The other sandboxes are left as they are.

### Maven and Gradle downloads in `bwrap`

`bwrap` runs each command in a new sandbox and keeps only the sandbox's home (`$HOME`) between them. Java takes its home from the user database, so Isengard directs both tools to the sandbox's persistent home. These settings apply only to `bwrap` and keep writes out of your own home directory. Downloads last until the sandbox closes. By default, each new sandbox starts with an empty cache. With the optional [package cache](#package-cache), each sandbox gets a private copy of the retained downloads before `setup`.

Before the project's `setup` commands, Isengard writes a `~/.mavenrc` that adds `-Duser.home=$HOME` to `MAVEN_OPTS`, keeping Maven's downloads in `~/.m2/repository`. Your own `MAVEN_OPTS` is kept and takes precedence, and `MAVEN_SKIP_RC=1` in `.sandcastle/.env` turns off the startup file.

Isengard sets `GRADLE_USER_HOME=/home/agent/.gradle` in every `bwrap` sandbox, including those that run checks without an agent. The Gradle wrapper saves its distribution there, and Gradle saves project dependencies there. The setting is available during `setup` and takes precedence over `GRADLE_USER_HOME` in `.sandcastle/.env`.

### A private Maven repository

In `bwrap`, `docker` and `podman`, an agent doesn't see your own `~/.m2/settings.xml`, so Maven can't sign in to a private repository. Give the sandbox its own sign-in with a token that can only download. Isengard needs no setting for this.

1. Create a token that is **read-only** and expires soon. Agents, and any code the build runs, can read it. If your repository only offers tokens that can also publish, don't use this.
2. Declare it in the gitignored `.sandcastle/.env`, and add the name without the value to `.sandcastle/.env.example`:

       PRIVATE_MAVEN_USER=
       PRIVATE_MAVEN_TOKEN=

3. Commit a settings file that names the variables and never holds their values, such as `.sandcastle/maven-settings.xml`. The `id` must match the repository's `id` in `pom.xml`:

   ```xml
   <settings>
     <servers>
       <server>
         <id>company</id>
         <username>${env.PRIVATE_MAVEN_USER}</username>
         <password>${env.PRIVATE_MAVEN_TOKEN}</password>
       </server>
     </servers>
   </settings>
   ```

4. Copy it into the sandbox's home with the first `setup` command in `.isengard/config.json`:

   ```json
   "setup": ["mkdir -p ~/.m2 && { [ -e ~/.m2/settings.xml ] || cp .sandcastle/maven-settings.xml ~/.m2/settings.xml; }"]
   ```

With `no-sandbox`, skip all of this: Maven reads your own `~/.m2/settings.xml`, and agents can read it too. `setup` also runs in your real home there, which is why the command above never replaces a settings file that already exists. Don't shorten it to a plain `cp`.

These steps don't cover `seatbelt`, where Java doesn't look for its settings in the sandbox's home.

The [package cache](#package-cache) never keeps the settings file.

### The Antigravity sandbox

An Antigravity ticket, plan and merge run in `bwrap` with one extra read-only mount: the token file. When the sandbox is ready, and before the project's `setup` commands, Isengard links it to `~/.gemini/antigravity-cli/antigravity-oauth-token` inside, and links it again before each role and each retro. So every agent starts from the host's current file, even when the host renewed the sign-in into a new file since, or something in the sandbox (`agy` saving a renewed token, a script or test an agent ran) replaced the link with a file of its own. The agent can read the file but not change or delete it, and cannot see the rest of Isengard's home. The sign-in is renewed on the host whenever Isengard reads the quota there (see below), and `agy` renews an expired one inside the sandbox for itself. Isengard only makes the link in a sandbox it builds: a sandbox passed in by a script or test, such as `noSandbox()`, runs on the host, where the link would replace the home's own sign-in. `CLAUDE_CODE_OAUTH_TOKEN` and `ANTHROPIC_API_KEY` are blanked in that sandbox even when `.sandcastle/.env` sets them, and a sandbox for any other provider never gets the token.

`bwrap` leaves any `PATH` folder inside your home out of the sandbox, which is where `agy` usually is (`~/.local/bin`). So Isengard also mounts the real file of `agy` read-only, at its host path, and runs it by that path.

A missing `agy` or sign-in stops a run, plan or merge before anything starts, naming `isengard login antigravity`.

Limits from Antigravity's terms:

- Use only your own account; never share or pool one plan between people.
- Turn off training use for private code in Antigravity's settings; by default Google may use what is sent for training.
- Set AI Credit Overages to "Never". Isengard can't see that setting, and unattended runs could spend credits.

### The Codex sandbox

A Codex ticket, plan, merge or fix runs only in `"sandbox": "bwrap"` (the default); any other sandbox is refused when the config loads. Isengard mounts `~/.isengard/codex/` (or `$ISENGARD_HOME/codex/`) writable at the same host path inside the sandbox and sets `CODEX_HOME` to it, so that when Codex renews `auth.json` by replacing the file during a run, the renewed sign-in is kept.

- **Cleaned before every use:** before each role, retro, quota reading or login, Isengard checks on the host that `auth.json` (if present) is an ordinary file, deletes everything else in `~/.isengard/codex/` and rewrites its own `config.toml`. Anything an agent leaves in that folder cannot reach the next run, another project or the host.
- **Credentials and sessions:** `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`, `CODEX_API_KEY` and `OPENAI_API_KEY` are blanked inside the sandbox (and `OPENAI_API_KEY` and `CODEX_API_KEY` are stripped from every host `codex` command), so Codex never sees another provider's credentials or bills an API key. Other providers' sandboxes never mount the Codex folder. Sessions are copied to `~/.isengard/sessions/codex/` (under `$ISENGARD_HOME` when set) after each role and copied back in before a resume; your own `~/.codex` is never read or written.
- **Preflight:** a missing `codex` on your `PATH` or a missing sign-in (`auth.json`) stops a run, plan, merge or fix before anything starts, naming `isengard login codex`.
- **One run at a time across projects:** OpenAI warns that sharing a ChatGPT sign-in across concurrent jobs can invalidate it, so Isengard allows only one Codex run at a time across all projects that share Isengard's home (`~/.isengard/` or `$ISENGARD_HOME`). The hold lives in `~/.isengard/codex-hold.json` (outside the mounted `codex/` folder, so no agent can reach it) and records the process id, project folder name and ticket (or `<feature>/plan`). The project name stays on your machine and never goes into commits, pull requests or committed files. A ticket, plan, merge, fix or resumed answer takes the hold before its quota check and keeps it across every role, retro and check fix-up until its work ends (finished, failed, paused, stopped or waiting for an answer). Multiple Codex tickets in one session take and release the hold in turn. A stale hold whose process is gone or reused is taken over automatically.
- **When Codex is busy:** while another project holds Codex, a named run (`isengard run <feature>/<NN>`), `isengard plan`, `isengard merge` (when it needs the merger up front; a merge that needs no agent takes no hold, and one that only needs the merger after a failed check ends `not-merged`), `isengard fix`, `isengard login codex` and `isengard login codex --remove` refuse at once; an `isengard run` session or `isengard watch` skips only the Codex ticket (continuing any other tickets; a watch tries again at its next check); and `isengard answer` records the answer without starting the resume. The busy message names what holds Codex, such as `Codex is in use by <project> (ticket <feature>/<NN>).`, `Codex is in use by <project> (<feature>/plan).`, or ``Codex is in use by `isengard login codex` (pid <n>).``. A live quota reading takes the hold briefly (at most 10 seconds); ticket work waits for a quota reading to finish rather than failing, while a quota check from another project during a run shows the last saved figures with their time instead of touching the sign-in.
- **Risk and revocation:** because the sign-in folder is mounted writable in a sandbox with network access, a Codex agent can read `auth.json` or damage the isolated sign-in (though it cannot reach your own `~/.codex` or other providers' credentials). OpenAI recommends API keys rather than a ChatGPT sign-in for automation; Isengard uses a ChatGPT sign-in locally on your own machine for tickets you accepted, without CI triggers from outsiders. If you suspect the sign-in was damaged or exposed, run `isengard login codex --remove` to delete the local folder, sign out of active sessions in ChatGPT's account security settings to end the sign-in on OpenAI's side, and run `isengard login codex` again if you want a fresh one.

## Quota

    isengard quota [--json]

Shows, for each provider the project lists (the one provider when there is no list), its limits: a label, the part left, when it resets and when the figure was read (in local time). A figure Isengard can't read is shown as unknown with the reason, and the command still exits 0; an unreadable quota never stops a run. `--json` prints the same, with ISO times, a `schemaVersion` (1) and a `suggestion` (the shared provider suggestion `{ "providers": [...] }`, plus `reason` when `reserve` applies):

    { "schemaVersion": 1, "quotas": [ { "provider": "antigravity", "limits": [ { "label": "Gemini Models: Weekly Limit Remaining", "group": "Gemini Models", "remaining": 0.94, "resetsAt": "2026-12-13T11:19:22Z", "readAt": "2026-12-12T10:00:00.000Z" } ] } ], "suggestion": { "providers": [ "antigravity" ] } }

`remaining` is a fraction from 0 to 1, or `null` when unknown; `resetsAt` and `readAt` are ISO times or `null`. A provider with no readable limits has an empty `limits`, an `unknown` reason and, when a figure was seen before, `lastSeenAt`.

- **Antigravity:** runs `agy usage --json` on the host with the sign-in from `isengard login antigravity`. Each bucket of each group is one limit (a weekly and a 5-hour one per group), labelled with the group and bucket names and carrying `group` as its own field in `--json`. Without a sign-in, or when `agy` is missing or fails, it is unknown. When a role's usual model is low and its second model has enough quota, the entry also has `switches`; see below.
- **Claude Code:** has no usage command, so Isengard keeps the last `rate_limit_event` it saw in the stream of any Claude Code run (implementer, reviewer, planner, merger, retros) in `~/.isengard/quota/claude-code.json` (under `$ISENGARD_HOME` when set), with the time it was seen. The five-hour and seven-day windows come from `unifiedWindows`: part left is 1 − `utilization`, reset is `resetsAt`. Fields Isengard does not recognise are ignored; a missing percentage is unknown, shown with the time of the last figure. A limit whose reset time has passed since the figure was seen is unknown too, with a `note` saying so: it may be full again, or you may have used Claude Code since. Before any run, it is unknown.
- **Codex:** starts `codex app-server` in the cleaned sign-in folder, asks for `account/rateLimits/read` and stops it after the reply or after 10 seconds. It reports the `5-hour` and `7-day` windows with remaining percentages and reset times (no token counts). Every live reading — and the last `rate_limits` in a Codex session file after each role — is saved in `~/.isengard/quota/codex.json` (under `$ISENGARD_HOME` when set) with its time. A live reading takes the Codex hold briefly; while another process holds Codex, Isengard shows the saved figures with their `readAt` time (marking limits whose reset time has passed as unknown, as for Claude Code). Between roles of a run that already holds Codex, live readings still run. Without `codex` or a sign-in, or when the reply cannot be read, it is unknown.
- **Other providers:** unknown.

On the Antigravity entry, `switches` lists the configured roles that would run on their [second model](#checking-the-quota-before-a-run) if they started now: the pipeline's roles in order, then the others (such as the planner, the merger and the fixer). Each has the `role`, its usual model (`from`), the model it would run on (`to`) and the `reason`:

    "switches": [ { "role": "planner", "from": "claude-opus-5-5-medium", "to": "gemini-4-neon-high", "reason": "antigravity's Claude and GPT models: Weekly Limit Remaining is at 3% (minimum 10%), resets 2027-01-01 19:21" } ]

It uses the figures in the same report and the limits earlier runs hit, so it can be there when the quota itself is unknown. The time in `reason` is local. `switches` is absent when no role would switch (also when both of a role's models are low) and when `minQuotaPercent` is `0`. The text form, and the question which provider to use in `isengard run` and `isengard plan`, print one line per role: `<role> would run on <to> instead of <from>: <reason>`. With `--ignore-quota`, the question leaves them out.

### Checking the quota before a run

Before a role starts, `isengard run`, `isengard plan`, `isengard merge`, `isengard fix`, `isengard watch` and `isengard answer` use a quota decision for that role and provider. An answered Question can pass that decision on to the command that resumes the role. The applicable limits depend on the provider.

- **Claude Code and Codex:** all reported limits count.
- **Antigravity:** only the limits of the model's group (`gemini-*` in the Gemini group; `claude-*` and `gpt-*` in the Claude and GPT group). A model with no known group is never held back. In `isengard run`, `isengard plan`, `isengard merge`, `isengard fix`, and resumes from `isengard answer` or `isengard run`, when a role's usual model is low and the role has a **second model** from the other group (see [Providers](#providers)) with enough quota left, Isengard runs the role on its second model instead: it prints one line before the role starts (`The <role> runs on <model> instead of <usual>: <reason>.`) and records the model that ran and `switchedFrom` on the run record. It skips, refuses or pauses only when both models are low (or when the role has no second model), giving both reasons and the first known reset time. The usual model always wins when it has enough quota, so a later role or fix-up returns to it after a reset. Retros, review-report follow-ups and fixer report follow-ups stay on the model their role ran on. When continuing an existing Antigravity session (after an answered Question or for a check or analysis fix-up) on a different model, Isengard tries resuming the session with the new model and falls back to a fresh session (`start: "fresh"`, with `startReason`) if Antigravity refuses before committing, without swallowing aborts, `limit-reached` or `went-silent`. Low fixer quota advisories (in `isengard quota --json`, the interactive provider picker, and assigned-provider warnings) appear for Antigravity only when both of the fixer's models are low.
- A limit is low when it has strictly less than `minQuotaPercent` left (default `10`; exactly the minimum is enough; `0` turns the check off). Unknown figures, unreadable providers and figures from before their last reset never hold a ticket back. When several limits are low, the one that resets last is reported, and the reset time is unknown if any of them has none.
- A limit a previous run hit (recorded as `limit-reached` in `.isengard/runs.jsonl`) counts as used up (`0%`) until it resets, also for later commands, or until the current session ends when it has no reset time. A newer reading of that limit takes precedence.

When a limit is low before a ticket's first role (or before resuming after an answer, including a merger's Question), `isengard run` skips the ticket with `<provider>'s <limit> is at <n>% (minimum <m>%), resets <time>` (in local date and time, or `reset time unknown`; when both Antigravity models are low, both reasons and `; first reset <time>` when known), leaves no branch, worktree or record (keeping an answered Question on the branch), shows it in the summary and live status, and moves on to check each remaining ticket. A skipped ticket is not replaced when `maxTickets` is set. `isengard run <feature>/<NN>`, `isengard plan <feature>` (before the planner or a resumed/continued role), `isengard merge` (when it knows up front it needs the merger: a conflict, a behind ticket with no `check`, or an answered Question) and `isengard fix` refuse with the reason and exit 1, leaving nothing changed or recorded. A merge that needs no agent checks no quota. When a merge starts without an agent (or after resolving a conflict) and only needs the merger after a failed check, low quota ends the merge `not-merged` with the reason and any reset time, pushes nothing, and Isengard never finishes it by itself after the reset. `isengard answer` always records the answer first and reports why the resume didn't start. Pass `--ignore-quota` on `run`, `plan`, `merge` (it works both up front and after a failed check), `fix` or `answer` (where it also passes through to what `answer` resumes) to start anyway on the usual model without reading quota, including after a run has just hit a limit. `isengard watch` refuses `--ignore-quota`. `isengard run --dry-run` reads the quota when a project marks a provider as `reserve` (to work out the suggestion) or when any taken ticket runs on Antigravity (unless `--ignore-quota` or `minQuotaPercent: 0` is set), and names the switched model and reason for any Antigravity ticket whose first role would switch.

In `isengard watch`, a ticket (or a resumed merge after a merger's Question) skipped for its quota does not count towards `watch.maxTicketsPerDay` and starts at the first check at which its quota is no longer low.

### Restarting a role after a limit hit on Antigravity

When a role hits a limit during its work, Isengard writes a failed run record with `limit-reached` and skips that run's retro. If the role has a second model, Isengard checks the other model's quota and recorded limit hits. When the other model can run, Isengard announces the switch and restarts the role once in a new agent session. Each run record names the model that ran. A restarted run on the second model also records the usual model and the reason in `switchedFrom`.

- A new ticket or plan's first role starts again from the base branch. Isengard saves commits from the cut-off attempt in a local failed-branch ref.
- Later roles, roles continuing after a pause or an answered Question, and ticket check or analysis fix-ups keep the commits on the branch and discard uncommitted changes. A restarted answer or fix-up gets the full prompt for a fresh agent session.
- The merger and fixer restore the branch to the commit where the cut-off attempt began, including any Question and answer commits already there. A cut-off main fixer run's commits go to a local failed-branch ref. A restarted check or analysis fix-up uses the same fix-up allowance.

`--ignore-quota` and `minQuotaPercent: 0` skip live quota readings for the restart. An active recorded limit hit for the other model group still prevents the restart. Retros and follow-ups for the reviewer's or fixer's report are never restarted.

If the other model cannot run or also hits a limit, the first role of a new ticket or plan fails, later or continued work pauses, a merge ends `not-merged`, and a fix ends `not-fixed`. A pause records the first known reset across the two models, while each failed run record keeps its own reset time.

### Pausing and continuing a ticket or plan

When a limit stops a later role (such as the reviewer of a ticket or a plan) from starting or finishing, Isengard keeps the finished work and ends the ticket or plan as `paused` instead of failing it:

- **Low quota before a later role:** the ticket or plan pauses with the low limit and its reset time (on Antigravity, only when both the usual model and its second model are low, recording both reasons and the first known reset time), and no run record is written for that role. Its branch is kept, nothing is pushed, and no pull request is opened.
- **A later role runs out of quota:** if the work cannot finish after a limit hit and any [restart on the other model](#restarting-a-role-after-a-limit-hit-on-antigravity), the ticket or plan pauses at that role. Isengard keeps its commits on the branch and removes its worktree and uncommitted changes.
- **Low quota before a check fix-up:** when the project's check fails and the fix-up cannot start, the ticket pauses at that role (`pause.checkFixUp: true`). The ticket record keeps the failed check attempt. A limit hit that ends the fix-up also pauses at that role. On continuation, Isengard runs the check first. If it passes, Isengard opens the pull request. Otherwise it checks quota again and runs the fix-up, resuming the last role's latest agent session when available, then runs the check a second time. This continuation gets a fresh fix-up allowance. `--ignore-quota` skips the live reading.
- **A limit hit stops work on an answered Question:** the ticket or plan pauses at that role and keeps the branch and answer for the next continuation.
- **A limit hit stops the first role of a new ticket or plan:** the ticket or plan ends `failed`. Isengard removes the branch so the next attempt starts over and keeps its commits in a local ref (see "Removed branches"). A later role that fails for any other reason also ends as `failed`.

Paused tickets get their own `Paused` section in the session summary, and `status.json` records their `paused` outcome.

The next `isengard run` (or `isengard plan <feature>` for a plan) after the reset continues a paused ticket or plan from the role it paused at, running only the remaining roles in a new agent session with their normal instructions (or as a resume after an answer when paused during one), and opens the pull request when the pipeline finishes:

- It stays on the same provider without asking, or uses the primary provider when the project no longer lists that provider.
- Before the reset, `isengard run` skips the paused ticket with the reason (`isengard run <feature>/<NN>` and `isengard plan <feature>` refuse with exit 1), and `--ignore-quota` continues it.
- A pause takes precedence over an older answered Question on the same branch.
- Commits a human added to the paused branch are kept and included in the pull request.
- If the branch already has an open pull request, the ticket is left alone as awaiting review (and `isengard plan` refuses); if pull requests cannot be looked up, the ticket is skipped (or `isengard plan` refuses) with that reason.
- If the paused branch has been deleted, the ticket or plan starts over from the first role.
- `isengard watch` continues a paused ticket at the first check after its recorded reset time, or on Antigravity at an earlier check as soon as the paused role's usual or second model has enough quota. After a limit hit with no known reset time it goes on early only once at the same role (see [The watch never loops](#the-watch-never-loops)). Otherwise it leaves the ticket alone until `isengard retry <ticket>` when the reset time is unknown (always leaving paused plans and paused tickets with an open pull request alone).

## Questions

Every role is told the same thing when it cannot go on without a human. If the spec, `CONTEXT.md` and the ADRs do not settle a point and a wrong guess would be costly, or only a human can fix the problem, it sets the ticket's status to `needs-info`, adds a `### Question <n>` entry (**What**, **Why** and **Options**, with its recommendation marked) under `## Questions` at the bottom of the ticket, commits and stops. Anything else it decides itself and notes under `## Comments`. A role that finished the work but left a check only a human can do (such as looking at a page by eye) sets the status to `ready-for-human` instead of `done`, and Isengard opens a draft pull request for it.

After each run Isengard reads the ticket's status on the branch. `needs-info` with an unanswered Question ends the run `asked`: the retro is skipped (its reason is recorded, and the retro runs when the work really ends), the later roles do not run, nothing is pushed, no pull request opens, and the branch is kept even if the Question is its only commit. The ticket record gets the `asked` outcome and the Question. The session summary lists "Questions asked" with the first line of each, or the line below when the first is only the "What" label. `isengard run` skips a ticket whose branch is `needs-info`, saying "waiting for an answer". A ticket whose branch has an answered Question (status back to `ready-for-agent`) is resumed: its pipeline restarts at the role named in the ticket's last `asked` run record, in a new run that resumes that run's agent session (record `start: resumed`). When the provider cannot resume, no session id was captured or Sandcastle's precheck fails, the same role starts fresh with a prompt pointing at the answer (`start: fresh`, with `startReason`). The retro runs when the resumed run really ends, and the pull request opens when the pipeline finishes.

### Private details

Before it finishes a ticket, the reviewer looks for private details in everything the branch would publish: the diff, the messages of the branch's commits and the ticket file. In a repository that is not public it looks for passwords and keys only; in a public one, or one whose visibility can't be read, it looks for names of people, other projects and work details too. Values that are plainly made up, such as those in a test fixture, don't count. It is not given the names of your other projects, so it judges by reading and can miss a project name that looks like an ordinary word. A plan gets no search.

When it finds any, it first commits its other refinements, then asks one ordinary Question for all of them: the ticket ends `asked`, nothing is pushed and no pull request opens. The Question names the file and line, or the commit, of each finding, but never repeats the detail, so it can be published with the ticket. Its options are "It's fine" and "Remove it". Answer it with `isengard answer`, which resumes the reviewer:

- "It's fine": the reviewer carries on, and its report says the private details were settled.
- "Remove it": the reviewer takes the detail out, then replaces the branch's commits since it left the base branch (`git merge-base <base> HEAD`) with one commit holding the same work, whose message sums up the ones it replaces without the detail. It reads the new history once more to make sure the detail is gone, and its report says only that the private details were settled, not where they were. That single commit is what reaches the pull request.

The old commits stay in your own repository's Git objects, and earlier run records still name them, until Git cleans them up; neither is ever pushed. The Question and its answer stay in the ticket file, which is published with the pull request, so `isengard answer` reminds you of that: keep private details out of the answer too. A ticket can now stop on such a Question under the watch as well; the watch resumes it at the next check after you answer.

## Answering a Question

    isengard answer <ticket> "<text>"
    isengard answer <ticket> --file answer.md
    echo "<text>" | isengard answer <ticket>
    isengard answer <ticket> "<text>" --no-resume
    isengard answer <ticket> "<text>" --ignore-quota

`<ticket>` is the id the records use, `<feature>/<NN>` (a feature name answers a spec's Question; see "Questions on a spec"). The command first adds `**Answer** (<date>):` and the text under the open Question in the ticket file, sets the status to `ready-for-agent` (or, for a Question asked during an analysis fix-up, back to the `done` or `ready-for-human` it had) and commits `Answer question <n> on <ticket>` on the ticket branch. It works in a temporary git worktree outside the project folder and removes it afterwards, so your checkout (its branch, working tree and index) is never touched. It then appends an `answer` record. A Question is open until an `answer` record names its ticket and number.

It fails, writing nothing, when the ticket has no branch here, when it has no open Question, or when its branch is checked out in another worktree.

By default the command then resumes the ticket straight away. It starts a session for that one ticket, which resumes it from the role that asked, as `isengard run` would. The answer is still only recorded, with a line saying why, when:

- a session is already running in the project (the project is claimed, see "One session at a time"): the next `isengard run` will pick the ticket up, so two sessions never work in one checkout;
- the session's preconditions fail (the base branch is not checked out, or tracked files have changes): the line says what to fix, and `isengard run` picks the ticket up afterwards;
- the provider's quota is too low for the role that asked (unless `--ignore-quota` is passed, which also passes through to what `answer` resumes): the line gives the reason, and the next `isengard run` or watch check resumes a ticket once there is enough quota (for a spec, it names `isengard plan <feature>`);
- Codex is held by another project (for a Codex resume): the line names what holds Codex, and the next `isengard run` or watch check resumes it once Codex is free (for a spec, it names `isengard plan <feature>`);
- the shared glossary is missing, unreadable, or (with `docker`) not visible to a container, or Docker is not ready (see "Shared glossary" and "Docker checks");
- you pass `--no-resume`.

The `answer` record's `resumed` says whether a resume was started.

## Retro

When a run's work ends, before the next role starts or the sandbox closes, Isengard resumes that run's agent session with one shared retro prompt. The role looks back at its own run: every command that failed and why, and where it wasted effort. It reports `findings` (each a `project-lesson`, `role-lesson`, `setup-issue` or `glossary-suggestion`, with a summary and detail) and `failedCommands` (whose verdict is `expected`, `project-lesson`, `role-lesson` or `setup-issue`, never `glossary-suggestion`) inside a `<retro>` tag. Isengard checks the JSON against a schema and asks once more if it is invalid. The retro happens whether the run committed, committed nothing or threw. A project lesson is written to the project's guidance on the ticket branch, in a commit of its own, unless the ticket limits which files may change: then the retro only reports it.

A retro never changes the outcome of its run or its ticket: a retro that fails is recorded as `failed` and nothing else changes, and its commits alone never make the next role run, keep a branch or open a pull request. The retro needs an agent provider that can resume a session; with any other provider, or with `"retro": false` in `.isengard/config.json`, or when the run failed with `limit-reached` (reason `limit reached`), it is recorded as `skipped` with its reason. Isengard sends each finding to its place (see Isengard's home below). Glossary suggestions always go to the lesson inbox, whatever `projectLessons` says and whether or not the retro committed. Project lessons are the retro's own commits on the ticket branch; if the retro committed nothing, or the ticket's work committed nothing and its branch is removed, they go to the lesson inbox instead, marked `project-lesson`. With `"projectLessons": "inbox"`, the retro prompt ends with the instruction not to edit or commit any project file and only to report project lessons, and every project lesson goes to the lesson inbox, whether or not the retro committed. A retro that commits anyway keeps its commit and its run's outcome: its lessons still go to the inbox, and Isengard warns that the branch holds a retro commit, naming it.

## Ticket size

The planner writes `**Size:** <small|medium|large> (~<N> lines)` after `**Status:**` when it can estimate the change. It counts added plus deleted lines, including tests, and excludes the configured tickets directory, scratch directories, lockfiles and generated files. The label comes from the unrounded count. Up to 150 lines is `small`, 151–500 is `medium` and more than 500 is `large`. The planner rounds the displayed count to the nearest 10 for small tickets (at least 10) and the nearest 50 for medium and large tickets. The `large` label is descriptive. You can edit the size when you review the plan.

Bare labels such as `Size: small` still work and carry no line estimate. The field accepts plain or bold Markdown and ignores case. A count alone, such as `Size: ~120 lines` or `Size: 120`, gets its label from the thresholds. With both a label and a count, Isengard keeps the stated label for routing and the count for the estimate.

With the small-ticket model rule, `Size: small (~80 lines)` and `Size: small` both select the role's `small-model` when configured. The bundled Claude Code implementer uses Haiku for `small` and Opus for `medium`, `large` or a missing or invalid size. The agent, quota readings and run record use the selected model, including after an answered Question.

A `model` set for the implementer, in `agents` or in a provider's entry, applies to every ticket and turns the rule off: set `agents.implementer.model` to `sonnet` to keep the old default. The rule applies only to Claude Code; other providers keep their own models. The reviewer stays on Sonnet, and the planner, merger and fixer on Opus.

## Check

With `check` configured, the reviewer runs every listed command after its last change if it edited any file beyond the ticket's own file, including documentation. If it changed nothing or only the ticket file, it skips the full check and Isengard runs it after the review. The reviewer still runs the tests that cover the change and tries the changed behaviour against real data where possible. Without `check`, the reviewer runs the project's checks and tests before committing.

When `check` is set in `.isengard/config.json` (or `config.local.json`), Isengard runs every listed command before it opens a ticket's pull request, and also when `isengard merge` brings an accepted ticket branch up to date (never for a plan, and never when the branch is already up to date). For a ticket pipeline, it runs only when the pipeline ended with commits, no Question and no pause, and the ticket's status on its branch is `done` or `ready-for-human`; `asked`, `blocked`, `no-commits`, `failed` and `paused` tickets never run it.

The check runs after the last role and its retro, before the sandbox closes, from the repository root with `setup` and `copyToWorktree` already applied. It runs in the ticket's sandbox or on the host when the project selects `no-sandbox`. Every command runs in order even after one fails. A non-zero exit fails the command, and each command has a fixed 20-minute timeout (`exitCode: null`, `timedOut: true`, with output stating it timed out).

When the check fails, the last role of the pipeline (normally the reviewer) gets a fix-up. It starts in the same sandbox and resumes that role's agent session (the one its last run reported). The prompt lists every failing command with the end of its output (the same tail the record keeps) and asks the role to make the check pass without loosening the project's standards. When the provider cannot resume, no session id was captured or the resume is refused, it starts fresh with the role's prompt, the ticket text from the branch and the fix-up prompt (`start: fresh`, with `startReason`). The fix-up gets its own run record with the role's name and `checkFixUp: true`, and its own retro. The quota check and [restart after a limit hit on Antigravity](#restarting-a-role-after-a-limit-hit-on-antigravity) apply as for any later role. A limit hit that stops the fix-up pauses the ticket at that role. Another failure ends the ticket `failed` with its branch kept.

After the fix-up, Isengard reads the ticket's status on the branch again. An open Question ends the ticket `asked` (the check runs again when it resumes, because the resumed role is the last one). Statuses outside `done` and `ready-for-human` end it `blocked`. Otherwise the check runs a second time. A pipeline has one check fix-up allowance and gets a fresh one when it resumes after an answer or a pause. When the second check passes, the pull request opens as usual (a draft for `ready-for-human`) and the record's `check.outcome` is `fixed` with two attempts.

When every command passes the first time, the pull request opens as usual (a draft for `ready-for-human`). Whenever the check ran, the pull request body lists, under "Check commands:", each command of the last attempt with its result (`passed`, `failed` or `timed out`) and says "The check passed only after a fix-up." when the outcome is `fixed`. The final sentence names where Isengard ran the check before the pull request opened and distinguishes it from the project's CI. Earlier attempts are not listed. Without a `check`, and for a plan, the body has no such list. When the check still fails after the fix-up, a draft pull request opens whose body says the check failed after one fix-up, gives the same list (so each command of the last attempt shows as passed, failed or timed out) and points to `.isengard/runs.jsonl` for the output, the ticket's outcome is `check-failed`, and the session summary lists it under "Draft pull requests opened (check failed)" with its link. Command output stays in the local ticket record and never appears in a pull request body, a commit or the live status. The console and `status.json` say when the check is running and whether it passed or which commands failed.

During `isengard merge`, Isengard uses the same check in a sandbox with no provider when bringing a behind ticket branch up to date, and again after the merger runs; if the check fails, it tests the base commit alone first, and if the check still fails after the merger tried, nothing is pushed or merged (see [Merge](#merge)). Its results are kept in the ticket record's `merge` object rather than `check`.

## Analysis

When a project requires every pull request to pass a code analyzer before it opens, add `analysis` to `.isengard/config.json` (or to `.isengard/config.local.json`, which replaces the whole `analysis` key as usual):

    "analysis": {
      "commands": ["./scripts/analyze.sh"],
      "env": ["ANALYZER_TOKEN"],
      "unreachableExitCode": 75
    }

Projects without `analysis` retain their current workflow unchanged: prompts, pull request texts, records and live status stay byte-for-byte the same. There is no default, and Isengard never looks for an analyzer by itself. `analysis` works with or without `check`, and with or without `featureBranch`.

Analysis ships in the next minor Isengard release. Projects that opt in must upgrade Isengard on every machine that runs the project before adding `analysis` to `.isengard/config.json`, because older versions reject unknown keys.

### Settings and validation

`analysis` must be an object; unknown keys inside it are refused when the config loads:

- `commands` (required): a non-empty list of non-empty shell command strings, validated like `check`.
- `env` (optional): a list of environment variable names (`[A-Za-z_][A-Za-z0-9_]*`), never values. An entry that is not a valid variable name is refused without repeating it in the error message, in case a token was pasted there (malformed JSON errors omit source text as well).
- `unreachableExitCode` (optional): a whole number from `1` to `125` that a command returns when the analyzer cannot be reached.

### Credentials, preflight and security

Before starting any agent or remote operation, `isengard run`, `watch`, `answer`, `fix`, `merge` and `finish` (including `finish --skip-analysis`) check every variable listed in `analysis.env`; `isengard fix <ticket> --list` is the exception, as it spends nothing and skips the credential check. If any name has no value, the command refuses, naming the variable and both places to provide it (never printing a value).

For each listed name, Isengard checks its own environment first (a non-empty value takes precedence) and then falls back to `.isengard/analysis.env` in the project's main folder (including under `isengard watch`, which runs from `.isengard/base/`). That file must be a regular file with one `NAME=value` entry per line (split on the first `=`; null bytes are refused). Only names listed in `analysis.env` are read from it.

When a listed name has a non-empty value in the environment and `.isengard/analysis.env` also has a line for that name whose value is different or empty, Isengard warns once at command start (`isengard watch` warns when it starts, not for every ticket): it names the variable, states that the environment's value is used and `.isengard/analysis.env` is ignored, and suggests `env -u <NAME> isengard ...` or removing the line from the file (never printing a value, part of one or its length). There is no warning when only one place has the name, when both values are the same, or when `analysis` is not set.

Those commands, and `isengard plan` (which never needs a credential), refuse to start when:

- `.isengard/analysis.env` is tracked by Git or not ignored by Git (add `/.isengard/analysis.env` to `.gitignore`);
- `copyToWorktree` would copy `.isengard/analysis.env` or any directory containing it (such as `.isengard` or `.`).

To keep credentials away from agents:

- **Separate sandbox without an agent:** Isengard runs the analysis on a commit snapshot in its own disposable sandbox with no agent. Only that sandbox receives the `analysis.env` values (and `ISENGARD_*`); ticket sandboxes, check sandboxes and agent prompts never receive them. Under `no-sandbox`, Isengard also blanks the configured `analysis.env` names and `ISENGARD_*` in ordinary agent and check sandboxes.
- **Redaction:** Isengard replaces every configured `analysis.env` value with `***` before keeping, printing, streaming or sending output, logs, records, warnings or errors.
- **Token scope:** agent-written code under analysis still runs with the token present (for example, test suites measuring coverage). Use a token scoped only to submitting an analysis and reading its result.
- **Limits of `no-sandbox`:** with `"sandbox": "no-sandbox"`, there is no isolation boundary: agents run with the developer's own rights and can read `.isengard/analysis.env` on disk or a variable exported in the terminal.
- **Never expose a token in config or Sandcastle env:** never put a token in command text (`config.json` or `config.local.json`) or in `.sandcastle/.env`, which Sandcastle passes to agents.

### What agents know beforehand

When `analysis` is set, the `# Context` of coding roles (`implementer`, `reviewer`, `fixer` and `merger`, never `planner`) gets one line saying that Isengard runs the project's analysis after their work to have a code analyzer judge the change, that they cannot run it themselves, and to follow the project's written standards, including any coverage target, from the start. It never names the commands, variables or `.isengard/analysis.env`. Record coverage targets and analyzer expectations in the project's own instructions (such as `CLAUDE.md` or coding standards), which agents already read; Isengard has no setting for a coverage target.

### How one analysis runs

Isengard checks out the exact commit to analyze on a temporary branch (`isengard/analysis-<id>`) in a separate sandbox with no agent, using the project's chosen `sandbox`, `setup`, `copyToWorktree` (refusing paths outside the worktree, the whole repository, `.git`, or paths overlapping tracked files) and active package cache when available. Afterwards — whether it passed, failed or was interrupted — Isengard closes the sandbox discarding its worktree and deletes the temporary branch, so uncommitted edits are never seen and nothing the commands write comes back.

Commands run in order from the repository root with a fixed 20-minute limit per command. Unlike `check`, the first failure stops the remaining commands. Besides `analysis.env`, each command receives three variables:

- `ISENGARD_BRANCH`: the real branch name (such as the ticket branch or feature branch, never the temporary branch);
- `ISENGARD_BASE`: the branch the pull request targets (the feature branch when `featureBranch` is set, otherwise `baseBranch`; for `isengard finish`, the project's `baseBranch`);
- `ISENGARD_COMMIT`: the exact commit SHA being analyzed.

Results from `check` are not carried over between sandboxes: analysis commands that need a coverage report must produce their own coverage output. Have analysis commands print their findings at the end of their output, because Isengard keeps only the last 12,000 characters of stdout and stderr combined (many analyzers print only a link by default).

A scanner that reads Git history (such as Sonar's blame step) can fail in the analysis worktree with a missing Git object; for Sonar, passing `-Dsonar.scm.disabled=true` avoids it.

One analysis ends in one of three outcomes:

| Outcome        | When                                                                                                                     |
| -------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `passed`       | Every command exited `0`.                                                                                                |
| `not-analyzed` | A command exited with `analysis.unreachableExitCode`, `126` or `127`, timed out, or the sandbox/`setup` failed to start. |
| `refused`      | A command exited with any other non-zero exit code.                                                                      |

Isengard cannot recognise an analyzer outage on its own: without `unreachableExitCode`, an unreachable analyzer that exits with an ordinary non-zero code counts as `refused`.

An authorization error from the analyzer has the same problem: the scanner usually exits with the same non-zero code as a failed quality gate, so Isengard counts it as `refused` and sends it to an agent that cannot fix it. A small script around the scanner can recognise that error and exit with `unreachableExitCode`, making the outcome `not-analyzed` instead:

```sh
#!/bin/sh
out=$(mktemp) || exit 1
trap 'rm -f "$out"' EXIT
sonar-scanner -Dsonar.scm.disabled=true "$@" >"$out" 2>&1
status=$?
cat "$out"
if [ "$status" -ne 0 ] && grep -qi 'not authorized' "$out"; then
  exit 75
fi
exit "$status"
```

### Analysis fix-ups, outcomes and public disposition

In a ticket's run, analysis follows a passing `check` (or the pipeline directly when `check` is not set), before pushing or opening the pull request, for `done` and `ready-for-human` tickets that made commits. It never runs when `check` failed, when a ticket made no commits, or for plans.

- **`passed` or `not-analyzed`:** the pull request opens as usual (a draft for `ready-for-human`). On `not-analyzed`, Isengard logs a warning locally and does not stop the work.
- **`refused`:** the pipeline's last role gets an **analysis fix-up**, resuming its agent session (or starting fresh when it cannot resume) with the redacted findings. The prompt tells it to fix the cause without silencing findings, excluding files or lowering thresholds, to write tests that verify behaviour rather than merely executing lines, to leave the ticket's status alone, and to ask a Question when a finding needs a human decision.
- **Up to two analysis fix-ups:** a ticket gets at most two analysis fix-ups, separate from the check's one fix-up. Each fix-up run is recorded with `analysisFixUp: true` (and its own retro in a ticket pipeline). When a fix-up leaves commits, `check` (if set) runs again and then analysis runs again; when it leaves no commits, analysis is not repeated on the unchanged commit. If `check` fails after the first analysis fix-up, the second analysis fix-up is spent on that check failure; if `check` fails after the second, the ticket ends `check-failed` as with any failed check.
- **Pauses and Questions:** a pause before or during an analysis fix-up keeps the branch and the number of fix-ups already used (`pause.analysisFixUpsUsed`). Continuing normally starts at the check. When a provider limit interrupts the role while it is continuing after an answer, `pause.question` identifies the answer and the next run resumes that role before checking again. A crash during that continuation also leaves the answer for the next run. In both cases the fix-up count and the ready status (`done` or `ready-for-human`) restored by `isengard answer` carry over. A later fix-up starts from its findings, and finishing or retrying discards the old continuation.
- **Still refused:** after two analysis fix-ups, Isengard opens a **draft** pull request and ends the ticket `check-failed` (so `isengard tickets`, `isengard watch` and `isengard fix` handle it the same way; a reviewer's report also sets its first line to "Look at this first").

Findings (the last 12,000 characters of redacted output per failing command) and `not-analyzed` reasons stay in the local ticket record in `.isengard/runs.jsonl` (under `analysis`, with `outcome` `passed`, `fixed`, `refused` or `not-analyzed` and each attempt's `commit`, `commands` and any `reason`). Live status in `.isengard/status.json` carries only `analysis: { state }` (`running`, `passed`, `refused` or `not-analyzed`), never commands, findings or output. Pull request descriptions and comments show only a single public disposition line — `Analysis passed on commit <short sha>.`, `Analysis passed on commit <short sha> after a fix-up.`, `Analysis refused this change. See the local ticket record in .isengard/runs.jsonl for the findings.`, `Analysis was not completed.`, or (on a final pull request) `Analysis was skipped.` — and never disclose commands, output or reasons.

Analysis also runs in [Fix](#fix), [Merge](#merge) and [Finish](#finish).

## The reviewer's report

When the pipeline has a reviewer, a ticket's pull request starts with the latest complete report from that pipeline. It says "Ready for you" or "Look at this first" and gives a reason when something needs attention. It lists how the reviewer checked each acceptance criterion, what it tried the change on, what it fixed and whether any private details were settled. Any criterion still unchecked, a `look-first` verdict, a check left for a human, a failed check or a refused analysis makes the first line "Look at this first". The report leaves the pull request's draft status to the usual rules.

If the reviewer skips the configured check under the Context's rule, it can mark a requirement with `"checked": false` and `"waitsForCheck": true` when all that remains is Isengard's check result. When the check record says `passed` or `fixed`, Isengard counts that requirement as met and shows ✅ with "Isengard's check passed" after the reviewer's explanation. If the check failed or there is no check record, the requirement still counts as unchecked.

Isengard reads the reviewer's reply before its retro, even if the reviewer committed nothing. The report names the commit it covers and lists any later commits, such as a lesson committed by the retro. If a normal pull request or a draft for a human check has no usable report, it starts with "The reviewer gave no report." Plans and pipelines without a reviewer have their usual descriptions.

## Isengard's home

Role lessons, glossary suggestions and setup issues are yours, not the project's, so they are kept on your machine under `~/.isengard/`, or under the folder named by the `ISENGARD_HOME` environment variable when it is set. Nothing from it is ever written into a project or committed.

- `lessons/inbox/`: role lessons, glossary suggestions, and project lessons the retro did not commit or from tickets whose branch was removed.
- `lessons/done/`: lessons a lesson review has handled.
- `setup-issues/`: open setup issues. Delete a file once you have fixed the issue.

Each finding is one markdown file named `<date>-<role>-<slug>.md`. Its front matter holds `kind`, `role`, `project`, `ticket`, `session` and `started` (when the run started), and its body holds the finding's summary, detail and command. The session summary at the end of `isengard run` lists the setup issues the session found, with their files.

## Records and live status

Isengard writes two files to `.isengard/`, for you and for tools such as Palantír. Both carry a `schemaVersion`.

Isengard also creates `.isengard/.gitignore`, which hides everything in the folder from git, when there is none. It never changes one that is already there, so if you commit your own, make it ignore everything except the files you want to commit, such as `config.json`.

`runs.jsonl` is append-only, one JSON object per line. New lines use schema version 13. Versions 1–12 remain readable. A plan session's lines use the ticket id `<feature>/plan`.

Schema 13 adds an optional `switchedFrom` object (`{ model, reason }`) to Run records for when Antigravity ran a role on another model instead of its usual one. Older records without `switchedFrom` remain readable.

Schema 12 adds optional fields to Run records and Ticket records.

- A Run record can include `effort`, the configured effort string passed to the provider, and `resolvedModel`, the exact model identifier when the provider reports one that differs from `model`. Failed or interrupted runs retain the usage received before they stopped in the existing `tokens` fields. Unreported token counts are `null`.
- A Ticket record can include `size`, the size parsed when the pipeline started, as `{ label, estimatedLines }`. The line estimate is `null` for a bare label. When a ticket pipeline started by `run`, `watch` or `answer` ends with commits that Git can measure, `changedLines` is the number of additions plus deletions across those commits, including tests. It excludes the configured tickets directory, `.scratch/`, lockfiles, binary entries and files marked `linguist-generated` in the measured revision.

- A `"kind": "run"` line is written as soon as each run ends. A check fix-up run — for a ticket, a fix, or the merger's one more try after a resolved conflict — has `checkFixUp: true`, and an analysis fix-up run (including one spent on a check failure during the analysis phase or resumed after an answer) has `analysisFixUp: true`. It holds the session id, ticket, role, `roleHash`, provider, model, start and end time, outcome (`committed`, `no-commits`, `failed` or `asked`), `failure` (when `outcome` is `failed`, for tickets, plans and merges), `start` (`new`, `resumed` or `fresh`), `question` (the Question's number, when the run asked) and `agentSession` (when the provider reported one), tokens (`input`, `output`, `cacheRead`, `cacheWrite`), branch and commits. Tokens are the whole run's totals, and `null` when the provider reports none. A `retro` object holds the retro's `outcome` (`done`, `skipped` or `failed`), a `reason` when it was skipped or failed, its own `tokens` (counted the same way), its `commits` (apart from the run's) and its `findings`, each with a `kind` and a `summary`.
- A `"kind": "ticket"` line is written once a ticket's pipeline ends, with the session id, ticket, outcome (`done`, `ready-for-human`, `check-failed`, `blocked`, `no-commits`, `failed`, `asked`, `paused`, `merged`, `look-again`, `not-merged`, `fixed` or `not-fixed`), `failure` (when `outcome` is `failed`, or `paused` after a run hit a limit, carrying the same failure as the failed run) and pull request link (`null` when none was opened). Whenever the project's check ran, the ticket line also has `check`: `outcome` (`passed`, `fixed` or `failed`) and `attempts`, each `{ commands: [...] }` where every command has `command`, `exitCode` (`null` on a timeout), `timedOut`, `durationMs` and, for failing commands only, `output` (the last 4,000 characters of stdout and stderr together). Whenever [Analysis](#analysis) ran, the ticket line also has `analysis`: `outcome` (`passed`, `fixed`, `refused` or `not-analyzed`) and `attempts`, each with `commit`, `commands` (with redacted `output` up to 12,000 characters on failing commands) and, for `not-analyzed`, `reason`. A `paused` ticket line also has `pause` (`role` to continue from, `provider`, `question` when paused while resuming after an answer, `checkFixUp` for a check fix-up, and `analysisFixUpsUsed` during the analysis phase) and, when the role never started, `lowLimit` (`limit`, `remaining`, `remainingPercent`, `minQuotaPercent`, optional `resetsAt`, and `reason`) instead of `failure`. A ticket line also has `startedAt`, `ticketBlob` (the ticket file's blob id on the base ref when the pipeline started, `null` if unreadable) and `startedBy` (`run`, `answer`, `watch`, `plan`, `merge` or `fix`). A `not-merged` or `not-fixed` ticket line also has `reason`; when a merge failed its check, found the base broken, or could not start the merger after a failed check, `reason` names the failed commands and points to `.isengard/runs.jsonl` for their output (never carrying the output itself). A merge ticket line also has an optional `merge` object when Isengard ran or tried the check during the merge (distinct from `check`, which records the ticket's own check before its pull request opened): optional `check` (the check record for the updated branch, with the output of failed commands, omitted if the check's sandbox could not start after the merger), optional `baseCheck` (the check record for the base commit alone after the check failed on the branch) and `agent` (boolean saying whether the merger ran). A ticket line written by `isengard fix` also has a `fix` object (see "Fix"). A `not-fixed` line is passed over when a ticket's state is worked out: the ticket keeps the state it had. `merged`, `look-again` and `not-merged` come from `isengard merge`; `not-merged` is not `failed`, so it never makes finished work look failed and the watch's skip ignores all three. An `asked` ticket line also has `question`: its `number`, `text` and the `role` that asked. `ready-for-human` means the agent finished the work but left a check only a human can do, so a draft pull request was opened. `check-failed` means the project's check still failed after one fix-up, or analysis still refused after its fix-ups, so a draft pull request was opened. `blocked` means the pipeline ended with the ticket in any other state that isn't done and with no Question; nothing is pushed and the branch is kept, the session summary lists it under "Stopped without finishing or asking", and `isengard run` then skips the ticket with that reason until a human deals with the branch.

- A `"kind": "answer"` line is written by `isengard answer`, with the `project`, `ticket`, `question` (the number answered), `text`, `answeredAt` and `resumed` (whether a resume started).

- A `"kind": "retry"` line is written by `isengard retry`, with the `project`, `ticket` and `when`.

Ticket pipelines started by `run`, `watch` or `answer` record `size` when the ticket has a valid `Size` field at the start. It holds `label` and `estimatedLines`, which is `null` for a bare label.

The optional `commit` field on a `done`, `check-failed` or `fixed` ticket record identifies the ticket branch head when Isengard recorded the result. A merge record has `acceptedFailure: true` when `--accept-failure` lifted a recorded failure refusal. When the role crashes while continuing an analysis fix-up after an answer, the failed ticket record keeps the Question and its fix-up progress in `analysisQuestion`.

A `failure` object holds `kind`, `message` (the error's first lines, up to 500 characters), and for `limit-reached` also `limit` (the limit's name) and `resetsAt` (ISO timestamp) when known. Provider signals decide first (Antigravity's `AGY_ERROR:` line and Claude Code's last limit event in the run), then recognised provider messages; text the agent itself wrote never counts. A reset given as a duration (such as `4h3m32s`) is counted from when the run ended, falling back to the provider's quota reading when the message omits one. `kind` is one of:

- `limit-reached`: the provider said a limit or quota was used up (the run's retro is skipped with reason `limit reached`).
- `went-silent`: Sandcastle ended the agent because it printed nothing for too long.
- `did-not-start`: the sandbox or its `setup` commands failed before the agent started.
- `stopped`: the developer ended the run at once.
- `other`: any other failure (Isengard never guesses).

`roleHash` is the first 12 hex characters of the SHA-256 of the role's assembled text (its includes replaced), taken before the run's own ticket and spec details are added. It changes when a role file or a file it includes changes, so a run can be traced to the wording it used. Retro runs have no hash of their own.

For the reviewer on a ticket, the run line also has `report`. It holds the reviewer's `verdict`, optional `reason`, `requirements`, `triedOn`, `fixed` and `privateDetails`, plus the `commit` that Isengard recorded when it accepted the report. An unchecked requirement can carry the optional `waitsForCheck: true` field. The run record keeps the reviewer's `checked` and `waitsForCheck` values so Isengard can settle the requirement after a pause. Reports without the field still read as before. The value of `report` is `null` when no report was accepted. Lines of version 10 and older have no `report` and stay valid to read.

When a ticket's pipeline with a reviewer opens a pull request, including a draft, the ticket line has `review`. It holds the `verdict` (`ready`, `look-first` or `none`) and the optional plain-text `reason` shown on the pull request's first line. `none` means the first line says the reviewer gave no report. The field is optional on older records and absent from plans, fixes, merges and tickets that opened no pull request.

Lines of version 8 and older have no `check` or `check-failed` outcome, and stay valid to read. Lines of version 7 and older have no `failure`, and stay valid to read. Lines of version 6 and older have no `merged`, `look-again` or `not-merged` outcomes, no `reason` and no `merge` start. Lines of version 5 have no `roleHash`. Lines of version 4 have no `startedAt`, `ticketBlob` or `startedBy`, and there are no `retry` lines. Lines of version 3 have no `asked` outcome, `start` or `question`. Lines of version 1 and 2 have no `retro`, and stay valid to read.

Lines written by 0.1.0 have no `kind`. Each one describes a run and carries its ticket's outcome. Their token counts are too low, so treat them as unknown.

`status.json` (schema version 2) describes the session in progress: session id, start time, Isengard version, process id, `state` (`running` or `ended`), the queue, skipped tickets with their reasons, the ticket at work (`current`, with each pipeline role's progress, optional `check` status, optional `analysis` status and, during a merge, an optional `mergeStep`), finished tickets (with optional `check` and `analysis` statuses), and `updatedAt`. `current.mergeStep` says which step a merge is currently at: `updating` (making or pushing Git's merge commit), `checking` (running the project's check on the updated branch), `checking-base` (running the project's check on the base commit alone), `resolving` (running the merger) or `waiting-for-github` (waiting for the pull request's GitHub checks on the commit to be merged); it is omitted between steps and never carries command output. `analysis` carries only `state` (`running`, `passed`, `refused` or `not-analyzed`) and never commands, findings or output. The file is replaced atomically on every change and at least every 15 seconds. When the session ends it's marked `ended` and stays until the next session. If `state` is `running` but `updatedAt` has stopped moving, the session was interrupted. While a watch is alive the file also has a `watch` section (see "Watch"). A dry run writes neither file.

## Watch

    isengard watch                                    # check every 5 minutes
    isengard watch --interval 10 --max-tickets-per-day 4

`isengard watch`, started in the project's folder, runs until it is stopped, in the foreground, printing what it does. It checks once as soon as it starts, then every interval after the previous check ends (5 minutes unless `watch.intervalMinutes` or `--interval` says otherwise; the flags override the config). A check:

1. fetches the base branch from `origin`. If the fetch fails, nothing is started: the reason is printed and shown in the live status with the time it began, and the next check tries again;
2. brings `.isengard/base/`, a worktree of the project that the watch owns, to `origin/<baseBranch>`: it is created detached when missing, re-created when broken, and otherwise reset hard and cleaned after every fetch. Nobody should edit it;
3. works out the ready tickets from that worktree, counting a blocker done when it is `done` on `origin/<baseBranch>`, so merging a blocker's pull request on the host makes its dependent ticket start at the next check;
4. runs the ready tickets one at a time as ordinary sessions, in the order `isengard run` uses. Ticket branches are ordinary branches of the repository, cut from `origin/<baseBranch>`.

The watch never asks which provider a ticket runs on: new tickets go to the primary provider, and a ticket resumed after a Question or continued from a pause goes back to its recorded provider (see "Choosing a provider").

The developer's checkout is never touched: it may be on any branch with any changes. Records, logs and the live status go in the project folder, as `isengard run` writes them, and a relative `glossary` path starts at the project folder too (never `.isengard/base/`). A check that finds nothing ready costs only the fetch.

In a project that sets `featureBranch`, `isengard watch` works out its feature once from the branch checked out when it starts (with the same refusals as `run`, including a feature branch that `origin` lacks, leaving no claim and no live status) and stays on it, whatever you check out later. `.isengard/base/` follows `origin/<feature branch>`, ready tickets of other features on that branch are left out, and the sessions, merges and fixes the watch runs all use the watch's feature branch. Each check also fetches the base branch so `isengard tickets` counts new commits on it; a failure there only warns and never stops the check. While the watch holds the project's claim, `isengard tickets`, `answer` and `retry` take the feature from the live status; once the watch stops or its process is gone, the checked-out branch decides again. The settings are still read from the checked-out branch: if its `featureBranch` is missing or doesn't match the watch's feature branch, the watch starts nothing and says why, and `tickets`, `answer` and `retry` refuse, until you switch back.

While the watch is alive the live status has a `watch` section: `pid`, `startedAt`, `lastCheckAt`, `nextCheckAt`, `intervalMinutes` and `fetchFailure` (`reason` and `since`, or `null`), `startedToday`, `maxTicketsPerDay`, `skipped` (each skipped ticket and its reason) and, when `featureBranch` is set, `featureBranch`. It stays between sessions, when the session part says none is running, and is removed when the watch exits. A second `isengard watch`, or one started while a session is running, refuses to start: the watch holds the project's claim from its start to its stop, and its own sessions and resumed merges work under that claim.

### The watch never loops

The watch takes up work held back by a provider limit once the limit resets, or on Antigravity as soon as the role's usual or second model has enough quota, and leaves everything else that needs a human alone. All of these rules come from `.isengard/runs.jsonl`, so they hold across watch restarts:

- **Skipped for low quota:** starts at the first check at which its quota is no longer low.
- **Paused tickets:** continued from the paused role at the first check after the recorded reset time, and skipped before it with "paused at `<role>`; waiting for reset at `<time>`". Without a known reset time, it waits for a human ("needs a human after paused (reset time unknown); run `isengard retry <ticket>`"), unless it can go on early on Antigravity as described below. Paused plans are always left alone, and a paused ticket whose branch already has an open pull request is left alone as awaiting review.
- **First role hit a limit (`limit-reached`):** started again once at the first check after the recorded reset time, and skipped before it with "limit reached; waiting for reset at `<time>`". If that attempt hits a limit too, the ticket waits for a human ("needs a human after limit reached again; change the ticket or run `isengard retry <ticket>`"). A change to the ticket on `origin/<baseBranch>`, or `isengard retry <ticket>`, starts that count again. Without a known reset time, it waits for a human ("needs a human after limit reached (reset time unknown); change the ticket or run `isengard retry <ticket>`").
- **Before the reset, on Antigravity:** while such a paused ticket, or a ticket whose first role hit a limit once, waits, each check reads Antigravity's quota once. The ticket goes on at the first check at which its next role's usual or second model has enough quota, even before the recorded reset time or when that time is unknown. An unknown figure counts as enough, as before any role. A paused ticket is judged on the provider it continues on, and a limit-failed one on the first listed provider, so a limit-failed ticket goes on early only when that is Antigravity; the retry then runs on whichever provider the watch picks, as for any ticket. A ticket that paused because a run hit a limit with no known reset time goes on early only once: if it pauses that way again at the same role, it waits for a human whatever the quota ("needs a human after paused on a limit again (reset time unknown); run `isengard retry <ticket>`"). `isengard retry <ticket>`, a pause at a different role or any other outcome starts that count again. A pause for low quota, where no agent started, neither counts nor clears the count, and a pause with a known reset time doesn't either, so both go on early whenever there is enough quota. A ticket that keeps hitting a limit with a known reset time, while newer readings show enough quota, can therefore be continued at each check, up to the daily cap. The one-retry rule still holds for a first role: after a second limit hit in a row, the first role waits for a human whatever the quota. A role without a second model (such as with `secondModel: false`) keeps waiting as above, and so does every ticket with `minQuotaPercent: 0`, which turns this reading off.
- **Any other failure, `no-commits`, `blocked`, `check-failed`, or a failed merger resume (`not-merged`):** never retried on its own. The reason shown is "needs a human after `<outcome>`; change the ticket or run `isengard retry <ticket>`" (any other `not-merged` ticket simply awaits review).

The human-wait skip lifts when the ticket's file on `origin/<baseBranch>` has a different blob id than the record's `ticketBlob` (clarify the ticket and merge the change), or after:

    isengard retry <ticket>        # e.g. isengard retry watch/02

which appends a `retry` record. It refuses a ticket it doesn't know, and works whether or not a watch is running; the next check, or the next `isengard run`, may start the ticket. On a `branch-kept` ticket (see "Tickets"; a `failed` or `blocked` attempt that committed) it first starts the ticket over: it copies the branch's commits to a failed-branch ref (see "Removed branches"), removes the branch and any worktree on it, then deletes the branch from `origin` too when it was pushed (`git push origin --delete <branch>`, so the fresh attempt can push, and a running watch picks the ticket up at its next check), and only then appends the record, so a watch never sees the retry before the branch is gone. If the remote delete fails, the retry reports the branch and git's error, exits non-zero and writes no record; the commits stay safe in the failed-branch ref. Before it moves anything it reads the live status, and when a live session or watch is working on that ticket it refuses with "<ticket> is being worked on by a running session; stop it first or wait." and changes nothing; an ended or stale status never blocks, and a watch working on another ticket doesn't either. `retry` still never claims the project. It prints "Started <ticket> over: its N commits are kept in `refs/isengard/failed/…`.", ending "; removed the remote branch too." when a remote branch was deleted. When the local branch is already gone (an earlier retry saved the commits but failed to delete the remote branch) it says "its commits are kept in `<newest failed-branch ref>`" (no count), or "it had no local branch" when no such ref exists. The ticket's text and status on the base branch don't change, and the next attempt starts from the first role with no resumed session. For every other state the branch is left alone and only the record is appended: a `check-failed` ticket's branch is kept and still shows as `check-failed`, and a ticket awaiting review, waiting for an answer or paused keeps its branch too. `isengard run` is not affected by these skips, and skips a `check-failed` ticket whose branch still exists with a reason naming its draft pull request rather than as awaiting review.

The daily cap (`watch.maxTicketsPerDay`, default 10, or `--max-tickets-per-day`) counts each ticket the watch starts on the developer's local calendar day when its first run actually starts (not when it is picked or skipped), including resumes after an answer, continuations of paused tickets and retries after a limit. An automatic [restart on the other model](#restarting-a-role-after-a-limit-hit-on-antigravity) during a run belongs to the same ticket and doesn't count as another one. Sessions started by `isengard run` or `isengard answer` don't count, and the count is read from the records after a watch restarts. Once it is reached the watch starts nothing more that day and shows "daily cap of `<n>` reached" for the tickets that waited; the count starts again on the next local day.

While a watch is alive, `isengard run` (a dry run too) refuses with "A watch is running in this project (pid <n>, since <time>). Stop it with `isengard stop` first." and starts nothing, between the watch's checks included. `isengard answer` still records the answer on the ticket branch and in the records, starts nothing and prints "A watch is running in this project; it will resume <ticket> at its next check." The watch resumes the ticket at that check, from the role that asked and in the asking run's agent session where the agent can resume, as `isengard run` would. A watch whose process is gone holds nothing: the next command takes over its claim, so a crashed watch blocks neither command.

The first Ctrl-C stops the watch after the current ticket (at once when it is idle). A second Ctrl-C stops it at once, and the ticket at work ends as a failed session does.

## Run

    isengard run --dry-run         # list the ready tickets and their branches, change nothing
    isengard run                   # work through the ready tickets
    isengard run --max-tickets 2   # stop after two tickets
    isengard run --provider alternate   # choose each ticket's provider without asking (see "Choosing a provider")
    isengard run --ignore-quota    # start even when the provider's quota is below minQuotaPercent
    isengard run <feature>/<NN>    # run just that ticket, when it is ready (see below)
    isengard plan <feature> [--provider <name>|alternate] [--ignore-quota]   # split a spec into tickets in a pull request (see "Planning")
    isengard answer <ticket> "<text>" [--ignore-quota]   # answer a Question (see above)
    isengard retry <ticket>        # let the watch try a skipped ticket again (see "Watch"); <feature>/plan for a plan
    isengard tickets [--json]      # list every ticket with its readiness and why (see "Tickets")
    isengard stop [--now]          # stop the session or watch alive in the project (see "Stopping")
    isengard merge <feature>/<NN> [--head <sha>] [--provider <name>] [--ignore-quota] [--accept-failure]   # merge a ticket's pull request (see "Merge")
    isengard fix <feature>/<NN> [--note "<text>" | --note-file <path>] [--ignore-quota]   # change a ticket's pull request after a review (see "Fix")
    isengard fix <feature>/<NN> --list [--json]   # show what a fix would send, without spending anything (see "Fix")

### Choosing a provider

With two or more `providers` listed, a ticket runs on one of them, chosen by you, for its whole life: its implementer, reviewer and their retros. After readiness is worked out and before anything starts, `isengard run` on a terminal prints each provider's quota (as `isengard quota` does) and the tickets the session will take, each with a suggested provider, and asks. Without any `reserve` provider, the suggestion alternates through the listed providers, starting with the provider the latest ticket or plan in the records did not use (the provider of the most recent run record of a ticket or a plan's planner or reviewer; merges and fixes don't count), or the primary when there are no records. With a `reserve` provider, the suggestion leaves reserve providers out and takes turns among the non-reserve providers that can take the ticket, suggesting available reserve providers (with the reason printed above the choices) only when none of the others can take it (see [Reserve providers](#reserve-providers)). For one ticket that is the first provider in the suggestion.

Press Enter to accept the list. Type a ticket's number to move that ticket to the next listed provider (with two, the other one; reserve providers included); the list is shown again. Anything else is explained and asked again. Nothing is written until you accept.

- `--provider <name>` puts every ticket on that provider (including a reserve provider); `--provider alternate` takes the suggestion (and prints the providers and any reserve reason). A name that is not listed is refused with the listed names (exit code 2).
- With no terminal on standard input and output, no `--provider`, and a ticket that needs a choice, it starts nothing, exits with code 2 and names `--provider`.
- With one provider nothing is asked; `--provider` with its name or `alternate` is accepted.
- `--dry-run` prints the suggestion (and any reserve reason) and asks nothing; for taken Antigravity tickets it also prints the switched model and reason when the first role would switch (unless `--ignore-quota` or `minQuotaPercent: 0` is set).
- A ticket resumed after a Question, or continued from a pause, is never part of the choice. It stays on its provider (from `isengard run`, `isengard answer`, the watch, and a merger's Question alike), even if that provider is marked `reserve`. When that provider is no longer listed it uses the primary (for an answered Question, starting fresh without resuming the old session, with `startReason` noting the unlisted provider).
- A plan chooses its provider in the same way, and plans and tickets take turns together (see [Planning](#planning)). The merger takes no part in this choice: when it needs an agent it chooses its own provider, as [Merge](#merge) describes, without asking. Only `isengard watch` (for new tickets) always uses the primary, even when it is marked `reserve`, and never asks.
- A run that reaches its provider's limit never switches provider (see "Pausing and continuing a ticket").

Run records keep their format: `provider`, `model` and (when Antigravity switched models) `switchedFrom` say where each run went.

### Running one ticket

`isengard run <feature>/<NN>` (the ticket as in records, e.g. `isengard run palantir-actions/02`) works out readiness as `isengard run` does and runs only that ticket, through its whole pipeline, with records and live status as for any session. Other ready tickets are left alone. When the ticket isn't ready it starts nothing, exits non-zero and prints why, in the words `isengard tickets` gives (blocked, waiting for an answer, answered and waiting, check-failed, awaiting review, done, not for an agent, skipped). An unknown ticket is refused. It refuses while a watch is alive, as `isengard run` does. `--dry-run` with a ticket lists what it would run. `--max-tickets` with a ticket is refused as meaningless.

### Planning

A spec's `Status:` line takes `ready-for-planner` (written, waiting to be split), `needs-info` (the planner asked a Question on it) and `planned` (split, and the tickets are in), alongside the existing values. Only a human starts the planner, by name:

    isengard plan <feature> [--provider <name>|alternate] [--ignore-quota]

It runs one session with the pipeline `planner`, `reviewer` on the plan branch `sandcastle/<feature>/plan` (the config's `branchPattern` with the name `plan`), in a Sandcastle worktree as a ticket's is, with live status, run records, retros and a ticket record under the ticket id `<feature>/plan` (the record's `ticketPath` is the spec). The planner writes `issues/<NN>-<slug>.md` and sets the spec to `planned` in one commit; the reviewer checks the split. When the pipeline ends with commits and no open Question, Isengard opens a pull request titled `<feature>: tickets` (not a draft; with a ticket key, the key comes first, see "Ticket keys") whose body lists the tickets with their blockers. The tickets reach the base branch only when you merge it, and nothing runs on them until you start a run or a watch. For Claude Code, the planner's defaults are Opus with medium effort; each listed provider has its own defaults, and `model` and `effort` can be set in that provider's `agents.planner` (and in top-level `agents.planner` for the primary; see [Providers](#providers)). The spec checklist the planner checks a spec against is `roles/shared/spec-checklist.md`.

With two or more `providers` listed, a plan chooses its provider as a ticket does, and the planner, its reviewer and their retros all stay on the chosen provider:

- With a terminal and no `--provider`, after the spec, ticket, plan branch and Git checks pass, `isengard plan` prints each provider's quota, any reserve reason, and the plan (`<feature>/plan`) with the suggested provider selected (using the shared suggestion, where plans and tickets take turns together and reserve providers are suggested only when no non-reserve provider can run), and asks. Press Enter to accept, or type `1` to move the plan to the next listed provider (reserve providers included); anything else is explained and asked again. The project's claim is held while the question waits, and Ctrl-C (or `isengard stop`) ends it without starting anything or leaving a claim, hold, record or branch.
- `--provider <name>` runs the plan on that listed provider without asking (including a reserve provider); `--provider alternate` takes the suggestion without asking.
- Without a terminal and without `--provider`, the plan starts on the suggestion (unlike `isengard run`, it does not refuse for want of a terminal) and prints the chosen provider and any reason (`Planning on <provider>. …`). With two or more providers, one line names the chosen provider (and the suggestion's reason when there is one) before the plan starts.
- With one provider, nothing is asked (`--provider` with its name or `alternate` is accepted) and the plan runs on it as before.
- A paused plan or one with an answered Question continues on its recorded provider without asking (or uses the primary when that provider is no longer listed). If `--provider` is given then, it is not used and a line says so (`Ignoring --provider <name>: continuing the plan on <provider>.`).

An unlisted `--provider` name is refused before anything is claimed or started, with the listed provider names and exit code 2 (a missing value for `--provider` is also a usage error, exit 2). Ahead of the provider choice, `isengard plan` refuses, printing the reason, exiting 1 and starting nothing, when a session or watch holds the project (it claims the project for as long as the plan runs), the spec's status isn't `ready-for-planner`, the feature already has an `issues/` folder, the plan branch already exists (unless it is paused or has an answered Question waiting to be resumed, and has no open pull request), or the Git preflight checks fail. After the choice, it refuses with exit 1 and starts nothing when:

- the chosen provider is low on quota for the starting role (on Antigravity, when both its usual model and its second model are low, giving both reasons and the first known reset; when only the usual model is low, the planner or reviewer switches to its second model with a one-line notice and records `model` and `switchedFrom`), not signed in (or its program is missing), or in use elsewhere (the Codex hold), giving the reason and any known reset time;
- with `reserve` providers and no choice (`--provider alternate` or without a terminal), no provider can run, giving the reason and any known reset time for each provider (`No provider is available: …`);
- the shared glossary is missing or (with `docker`) not visible to a container, or Docker is not ready.

Pass `--ignore-quota` to start anyway when the chosen provider is low, or on the suggestion when a low quota is the only obstacle. Isengard keeps the plan on its chosen provider. On Antigravity, the planner and reviewer can [restart on the other model](#restarting-a-role-after-a-limit-hit-on-antigravity) when a limit interrupts their work. If quota prevents the reviewer from starting or finishing, the plan pauses and keeps its branch. Running `isengard plan <feature>` after the reset continues from the reviewer. If a limit stops the planner and it cannot finish on the other model, the plan fails and its branch is removed so the same command starts over.

`isengard stop` ends a plan session at once: a plan is one unit of work, so one SIGINT (and the first Ctrl-C) ends it as a failed session does, with its branch removed when it committed nothing. `isengard retry <feature>/plan` records a retry as it does for a ticket. If the planner (or the reviewer) asks a Question on the spec, the session ends as a ticket's does when its agent asks (outcome `asked`, no pull request, branch kept).

### Questions on a spec

The role asks as it does on a ticket: it sets the spec's status to `needs-info` and adds `### Question <n>` under `## Questions` at the end of `spec.md`, committed on the plan branch. The spec stays `needs-info` there and no pull request opens. Answer it with the feature name instead of a ticket id:

    isengard answer <feature> "<text>"
    isengard answer <feature> --file answer.md
    echo "<text>" | isengard answer <feature> --no-resume
    isengard answer <feature> "<text>" --ignore-quota

It writes the answer under the open Question in the spec on the plan branch, sets the spec's status to `ready-for-planner`, commits `Answer question <n> on <feature>/plan` and appends an `answer` record for `<feature>/plan`, working in a temporary worktree as it does for a ticket. Then it continues the plan from the role that asked, resuming that run's agent session where the provider can (otherwise the role starts fresh with a prompt pointing at the answer), and opens the pull request when the pipeline ends. `--no-resume`, `--ignore-quota` (which passes through to the resumed plan), `--file` and standard input work as for tickets. When the quota is too low to resume, the answer is still recorded and the output names `isengard plan <feature>` to run after the reset; running that command resumes the plan from the role that asked. The answer stays in the spec. It refuses, writing nothing, when the feature has no plan branch or no open Question, and, unless `--no-resume` is given, while a session or watch holds the project (the claim is taken before the answer is committed). A watch never plans.

### One session at a time

`isengard run` claims the project before it does anything else (after reading its arguments and the configuration) and gives the claim up when it ends: after a finished run, one with nothing ready, a refusal, a failure or Ctrl-C. The claim is the file `.isengard/claim.json`, separate from the live status; it holds the process id, when that process started, the command and when the claim was taken. Of several `isengard run` commands started at the same moment, exactly one gets the project.

A second `isengard run` while the project is held starts nothing, exits 1 and says who holds it:

    A session is running in this project (pid 4242, isengard run, since 2026-12-15 09:00, working on f/01). Wait for it or run `isengard stop`.

It says `no ticket started yet` instead of `working on <ticket>` while the first run is still waiting for a provider choice. A watch is named as ``A watch is running in this project (pid …, since …). Stop it with `isengard stop` first.`` `isengard run --dry-run` refuses the same way, but never takes, removes or reports a claim.

After a crash or a reboot nothing needs clearing by hand. A claim is stale when its process is gone, or when that process id now belongs to a process that started at another time. The next `isengard run` replaces it and prints `The last session (pid <n>, isengard <command>) ended without finishing; carrying on.` A claim does not go stale with the age of the live status: a paused session or a sleeping computer keeps its claim. `isengard plan`, `merge` and `watch` claim in the same way and refuse with the same messages, ahead of their other refusals. `isengard answer` on a ticket claims before it commits the answer and holds the claim until the resumed session ends; while another holds the project it only records the answer and prints one of the two lines above. `isengard answer --no-resume`, `tickets`, `quota`, `retry`, `stop` and `login` never claim the project and work at any time (Codex login and removal still take the cross-project Codex hold; see [The Codex sandbox](#the-codex-sandbox)). A watch's sessions, and a merge that a run or a watch resumes, work under the claim already held and never give it up. Whether a project is busy, or has a watch alive, comes from the claim only, never from the live status.

A run or plan waiting at the provider question holds the project. `isengard stop`, or Ctrl-C in its terminal, ends it: it starts nothing and leaves no claim.

### Stopping

The first Ctrl-C in an `isengard run` session stops it after the current ticket and says so. A second Ctrl-C stops it at once, and the ticket at work ends as a failed session does: if it had committed nothing, its uncommitted changes are discarded and its branch and worktree removed, so it can run again. This is how a watch behaves too.

From another shell in the project's folder:

    isengard stop          # one SIGINT: stop after the current ticket
    isengard stop --now    # two SIGINTs: stop at once

`isengard stop` signals the process that holds the project's claim: the watch if it is a watch, otherwise the session (a run that has not started a ticket included). It prints what it signalled and returns without waiting for the process to end. With nothing alive, or a process that is gone, it says "Nothing is running in this project." and exits 0.

Never type a bare `npx isengard`: if the command isn't installed in the project, npx downloads and runs an unrelated npm package that happens to be called `isengard`. Use `npx --no isengard …` (which fails instead of downloading) or a package script.

Run it from the base branch with no uncommitted changes to tracked files. It exits non-zero on a config error or failed preflight check, and zero after a session even if some tickets failed.

Source, design notes and Palantír (a pixel-art viewer for these runs): https://github.com/FredericoGon/palantir

MIT licensed.

### Removed branches

A ticket or plan that fails in its first role, or ends with no commits, has its branch removed so the next attempt starts over. If the branch holds commits beyond the base branch (an agent that committed and then crashed or hit a limit, or a retro's lesson), Isengard first copies them to a local ref, `refs/isengard/failed/<branch>/<time>` with the time in UTC, and says so in its log. `isengard retry` on a `branch-kept` ticket does the same, and leaves the branch of every other state alone. These refs are never pushed. List them with `git for-each-ref refs/isengard/failed/`, take one back with `git branch <name> <ref>`, and delete it with `git update-ref -d <ref>`.

## Merge

    isengard merge <feature>/<NN>
    isengard merge <feature>/<NN> --head <sha>
    isengard merge <feature>/<NN> --checked
    isengard merge <feature>/<NN> --accept-failure
    isengard merge <feature>/<NN> --provider <name>
    isengard merge <feature>/<NN> --ignore-quota
    isengard merge <feature>/plan

`isengard merge` accepts a ticket's pull request and takes it to the end with a merge commit. Only a human's yes starts a merge: by clicking Merge in Palantír, by typing the command, or by telling an interactive session to run it. `isengard watch` never starts a merge.

**Rule for interactive sessions:** run `isengard merge` only after the developer explicitly accepts that pull request, and pass `--head <sha>` with the commit they looked at so Isengard refuses if the branch moved since. Isengard doesn't try to detect who typed the command.

It is one session for one pull request: it claims the project and keeps a live status in `status.json` (with `mergeStep`, see "Records and live status"), so `isengard stop` and `--now` find it from the claim. It:

1. checks any configured `analysis.env` credentials up front (see [Analysis](#analysis)), fetches the base and the ticket branch from `origin`, and finds the branch's open pull request with `gh`;
2. refuses, starting nothing, changing nothing and writing no record, saying why, when: there is no open pull request; a session or a watch holds the project (checked first); with `featureBranch` set, the ticket's or plan's pull request targets another branch instead of the feature branch (naming the pull request, both branches, and saying to change its base on GitHub first); the ticket has an open Question; the local branch has commits that `origin`'s doesn't; the branch is checked out in a worktree that isn't Sandcastle's, or in a Sandcastle worktree with uncommitted changes; `--head` was given and isn't the pull request's head commit (it moved since you looked); the ticket's status on the branch isn't `done` (a `ready-for-human` ticket is refused with its own message unless `--checked` was given; for a plan, the spec's status on the plan branch must be `planned`); a check on the pull request failed, which it names; the pull request head has a recorded failure that requires an explicit override (see below); or, when the route needs the merger up front (a conflict, a behind ticket with no `check`, or an answered Question), no provider can run the merger (each provider's reason and the first known reset time are given, see [Choosing the merger's provider](#choosing-the-mergers-provider)), a `--provider` name it was given can't run, the shared glossary is missing or (with `docker`) not visible to a container, Docker is not ready, or the chosen provider's quota is too low for it (pass `--ignore-quota` to start anyway). A merge that needs no agent skips the provider, glossary, provider Docker token and quota checks, and ignores `--provider` (an unlisted name is still refused, with exit code 2, before anything starts), so it isn't refused when no provider can run (when `sandbox` is `docker` and the merge will run `check`, Isengard still checks that the Docker engine answers, the image exists and it is built for this user);
3. brings the local branch to `origin`'s, creating it when missing (leaving it alone when resuming a merger's answered Question, whose commits are local only). Your checkout needn't be on the base branch or clean;
4. routes the merge according to the fetched branches:

   | The branch                       | What Isengard does                                                                                                                                                                                             |
   | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | Up to date                       | Merges after any GitHub checks it needs to wait for. No project check and no agent.                                                                                                                            |
   | Behind, a plan, no conflict      | Updates it with Git, pushes by commit id, waits for any GitHub checks and merges. No check and no agent.                                                                                                       |
   | Behind, `check` set, no conflict | Updates it with Git and runs `check` in a sandbox with no agent. If it passes, pushes by commit id, waits for any GitHub checks and merges. If it fails, checks the base and may start the merger (see below). |
   | Behind, conflict                 | Runs the merger. For a ticket with `check` set, then runs `check` (with one more try if the base passes).                                                                                                      |
   | Behind, a ticket, no `check`     | Prints ``Setting `check` in `.isengard/config.json` lets Isengard merge a branch that is behind without an agent.``, runs the merger, and merges if the result is exactly Git's own merge.                     |
   | A merger's answered Question     | Runs the merger, then `check` for a ticket with `check` set. Always ends `look-again` or `asked`, or `not-merged`.                                                                                             |

5. for a `ready-for-human` ticket with `--checked`, commits the ticket's status as `done` on the branch from a temporary worktree (as `isengard answer` does), and pushes. The `--checked` flag says you did the check the ticket left to you. This step comes after the merger: when the merger ends `look-again`, the draft stays a draft and `ready-for-human`, and the second merge needs `--checked` again. If the pull request had GitHub checks before, this push waits for them too;
6. takes the pull request out of draft (`gh pr ready`) when it still is one. If that fails, the outcome is `not-merged` and the next merge tries again;
7. waits on the commit about to be merged when GitHub checks are still running or expected to report (see below);
8. merges the pull request with `gh pr merge --merge --match-head-commit <sha>`, so only the head Isengard checked is merged. It never uses `--admin` or `--auto`. When GitHub refuses (a required review, a branch rule), the outcome is `not-merged` and the reason carries GitHub's message.

Merge looks at the latest ticket record for the pull request's exact head. When that record is `check-failed`, refused analysis stops the merge even if the last analysis attempt was on an earlier commit and the head failed the project check. For a failed project check alone, merge refuses when the branch is up to date or the project no longer sets `check`. A behind or conflicting branch with `check` set can continue to the merge's own check in that case.

An unrecorded head, including one covered only by older records without `commit`, can proceed under the usual merge rules. A later `done` or `fixed` record for the head supersedes the failure. An analysis outcome of `not-analyzed` is allowed. Plans and continuations after the merger's answered Question skip the recorded failure check.

The refusal names the failed check or analysis and points to `isengard fix <ticket>` and `isengard merge <ticket> --accept-failure`. The flag overrides only the recorded failure. The requirement for `--checked`, open Questions, failed GitHub checks and other refusals still apply. The flag has no effect when there is no recorded failure to override. The override requires the merge command line. Palantír displays the refusal like other merge refusals.

`<feature>/plan` works on the plan branch `sandcastle/<feature>/plan`: its status check reads the spec on the branch, which must be `planned`. A plan branch that is behind is updated by Git with no agent and no check, since it holds only ticket files: Isengard makes the merge commit from `git merge-tree --write-tree <branch head> <base commit>` and `git commit-tree`, with the old head as first parent and the fetched `origin/<baseBranch>` commit as second, and the message `Merge <base> into <branch>` (after `<key>: ` when `ticketKey` matches). It pushes that exact commit by its id, sets the local branch to it and merges as above, writing a ticket record and no run record. A rejected push ends `not-merged` with the local branch where it was. A plan whose merge conflicts runs the merger like a ticket's (with no check afterwards).

A ticket that Git merges cleanly, in a project that sets `check`, gets the same merge commit, and Isengard runs the project's check on it itself, with no agent: the local ticket branch is set to the merge commit, and the check runs in a sandbox on it, made with the project's `setup` and `copyToWorktree`, with the 20-minute limit for each command. It never runs on the host. No provider is needed: no sign-in is mounted, no quota is checked and the shared glossary is not looked at; with `docker`, Isengard still checks that the engine answers, the image exists and it is built for this user. Whatever the check leaves in the sandbox's worktree, files or commits, is thrown away when it closes so it cannot block the next merge. When it passes, Isengard pushes the merge commit by its id, so nothing the check committed is pushed, waits for any GitHub checks and merges. A failing `setup` or sandbox, or a stop during the check, ends `not-merged` with nothing pushed and no agent started. While no agent runs, there is no run record.

When the check fails on the merge (after a clean Git update, a resolved conflict or an answered Question), Isengard first runs the whole check on the fetched base commit alone, in another sandbox made the same way, on a temporary local branch `isengard/base-check-<id>` at that commit, which is deleted afterwards whatever happens. All commands run, because one may need what an earlier one built, but only the commands that failed on the merge count: if any of them also fails on the base, the base itself is broken, and the merge ends `not-merged` with a reason that says so and names those commands; the merger doesn't start (or, after a conflict, doesn't get its second try). The base is checked at most once for each base commit in one merge, and the ticket record keeps it in `merge.baseCheck`.

When the base passes and Git had merged cleanly, the merger gets one attempt on top of the merge, which is already committed on the local branch: its prompt says so and lists the failed commands with the end of their output. Only then does Isengard check what the merger needs (the provider chosen for this merge, the shared glossary, Docker with that provider, the Codex hold and the quota; `--ignore-quota` skips the quota here too). If it can't start, the merge ends `not-merged` with the reason, and any reset time, and nothing is pushed; Isengard never finishes it by itself later. The merger has its run record and retro as usual, and `merge.agent` is `true`. The check then runs once more: if it still fails, nothing is pushed, the local branch goes back where it was, and the merge ends `not-merged`. Whenever the check fails, the reason names the failed commands and says that their output is in `.isengard/runs.jsonl`, where the ticket record's `merge.check` keeps every attempt; the output never reaches the reason, the live status or the pull request.

### Choosing the merger's provider

With two or more `providers` listed, a merge that needs the merger chooses its provider when the merger is about to start: up front, or after a failed check. Isengard takes the first provider that can run, in the order the suggestion for a ticket has (non-reserve providers take turns, reserve ones come last), and does not ask. A provider can run when it is signed in, not held by another project (Codex), and not below `minQuotaPercent` for the merger's model (on Antigravity, while either its usual merger model or its second model can run, trying both before moving to another provider; when both are low, both reasons and the first known reset are reported); an unknown quota counts as enough. A low provider is passed over even when no provider is in reserve. One line names the provider and why: `next in turn`, or the providers passed over with their reasons. With one provider, nothing is chosen and the merger runs on it.

- `--provider <name>` names the provider, and it is never replaced. If it can't run, the merge is refused (or ends `not-merged` after a failed check) with the reason. A name that is not listed is refused with exit code 2 before anything starts, whether or not the merge needs the merger, and a merge that needs no agent ignores `--provider` otherwise.
- A merger that asked a Question keeps the provider it asked on, so that its session can be resumed (the primary when that provider is no longer listed). A `--provider` given then is not used, and a line says so (`Ignoring --provider <name>: continuing the merger on <provider>.`).
- When no provider can run, the merge is refused before anything starts (or ends `not-merged` after a failed check, pushing nothing), with each provider's reason and the first known reset time (`No provider can run the merger: …`). `--ignore-quota` starts the merger on the first provider in that order for which a low quota is the only obstacle.
- The provider is chosen once per merge. The merger stays on it for check fix-ups, when it starts over from the branch, and when it restarts on Antigravity's other model after a limit hit. A limit hit that stops the merger ends the merge `not-merged`.
- A merger run doesn't count as a turn: the next ticket or plan is suggested the provider it would have been without it.

### The merger, `look-again` and checks

When the merger is needed, it (Opus, medium effort; a project's `agents.merger` settings win, per provider) runs on the provider chosen for the merge, in a Sandcastle sandbox on the ticket branch, with the project's `setup` and `copyToWorktree`. On Antigravity, if the merger's usual model is below `minQuotaPercent` (up front, on a restart round, or before a check fix-up) and its second model has enough quota, Isengard runs the merger on its second model, prints the switch line, and records `model` and `switchedFrom` on the run record. When merging the base (a conflict, or a project with no `check`), its prompt names the commit of `origin/<baseBranch>` as just fetched (never the local base), the ticket's text as on the branch, and the spec. When fixing a failed check on a committed merge, its prompt gives the failed commands and the end of their output instead. Its retro runs on the same model as for every role, and the live status shows it. It has a run record with role `merger` and its role hash; the run's `commits` leave out the commits that came from the base.

When the merger resolved a conflict on a ticket in a project that sets `check`, Isengard runs the project's check on the result in a sandbox. If the check fails, Isengard checks the base commit alone as above; if the base passes, the merger gets one more try, resuming its agent session with the failed commands and the end of their output (or starting fresh with `start: fresh` and `startReason` when the session cannot be resumed, none was captured, or Antigravity refuses a session continuation after a model switch). Before that second try, Isengard checks what the merger needs (including the quota and Antigravity's second model, unless `--ignore-quota` was passed). The second try has its own run record with `checkFixUp: true` and its own retro, and the check then runs once more. If it still fails, nothing is pushed, the local branch goes back where it was, and the merge ends `not-merged`.

After the merger finishes, Isengard checks that both the old branch head and the base commit are contained in the result; if not, the run failed. Once the check passes (when one ran), it runs `git merge-tree --write-tree <branch before> <base commit>`: the result is a plain Git merge only when that succeeds and its tree equals the tree of the branch after the merger and its retro.

When `analysis` is configured, Isengard analyzes a ticket's merger result after its check passes (or straight after the merger when `check` is not set) and before pushing: after a conflict resolution, after a merger fix for a failed check that left commits, after a checked resumed merger Question that changed code beyond a plain merge and the ticket file, or whenever the merger runs on a behind ticket in a project with no `check`. There is no analysis fix-up during a merge: if analysis refuses, nothing is pushed or merged, the local branch is put back where it was, and the merge ends `not-merged` with a reason pointing to `.isengard/runs.jsonl` for the findings; if analysis ends `not-analyzed`, Isengard warns locally and carries on. Updates that Git makes alone (an up-to-date branch or a clean Git merge with no agent), a checked merger run that leaves no code changes beyond a plain merge or the ticket file, and plans are never analyzed: nobody wrote new code, both sides were analyzed already, and Isengard waits for the pull request's own GitHub checks before it merges. If the latest `check-failed` record for the pull request head reports refused analysis, the merge requires a fix or `--accept-failure`, even when the branch is behind.

- **Plain merge** (not after a merger's answered Question; for example a project with no `check` and no conflict, or a merger after a failed check that changed nothing because a test had failed by chance): the developer has seen everything in it, so Isengard pushes and merges (waiting for any GitHub checks first).
- **Anything else** (resolved conflicts, a fix for a failed check, a project lesson the retro committed, or any resumed merger Question): Isengard pushes, posts one new comment on the pull request and ends `look-again`. The comment includes the merge commit's message, any other commits in the update, the check's result (under `Check commands:`, each command of the last attempt as `passed` and a note that they ran in Isengard's sandbox on this update and are not the project's CI — never command output; or a note that Isengard didn't check the update because the project has no `check` or it is a plan), the public analysis disposition line when analysis ran (never commands, output or reasons), a note when the pull request description holds a reviewer's report saying that report is from before this update, and a line saying to look again and merge once more. Merge again after you looked: the branch is then up to date and merges with no agent.

**Waiting for GitHub checks.** If the branch is up to date and Isengard pushes nothing, it waits when a GitHub check is still running. If all listed checks have passed, it merges straight away. When Isengard pushes a commit that is about to be merged, including the status commit from `--checked`, it waits for the checks listed at the start to report on the new commit. When GitHub lists no checks at the start, Isengard looks up the latest earlier commit on the pull request that has any and expects those checks to report on the head it will merge. On a head this merge did not push, it can go on after 2 minutes if GitHub still lists no checks and listed none at the start. A check that was pending at the start and disappears is still waited on for up to 20 minutes.

Isengard polls every 15 seconds for up to 20 minutes and holds the project's claim throughout. Live status shows `mergeStep: "waiting-for-github"` in `status.json`. The pull request must stay open at the expected head. Each expected check must report, matched by workflow and name, and all reported checks must pass. Isengard can retry a failed request to GitHub during the wait. The wait ends `not-merged` if a check fails, the time runs out, the pull request closes, its head changes, or the merge is stopped (`isengard stop`, `isengard stop --now`, or Ctrl-C). The reason names failed or outstanding checks, and any commit Isengard already pushed stays on `origin`. When none of the pull request's commits had GitHub checks, Isengard merges straight after the push, retrying for up to 30 seconds while GitHub works out whether it can be merged.

**When the base moves.** Before pushing a checked update that is about to be merged, and again after waiting for GitHub checks, Isengard fetches `origin/<baseBranch>` again. If the base moved away from the commit it merged or checked, Isengard starts over once from the branch as it is on `origin`. If the base moves again during that restart, the merge ends `not-merged`, saying the base kept moving and to merge again once it settles; anything already pushed stays on `origin`. A merge that ends `look-again` does not check whether the base moved or start over: the next merge brings the branch up to date.

**On a failure or stop.** Until something is pushed, every failure or stop (a failed check, a broken base, a refused or stopped analysis, low quota after a failed check, a rejected push, or a merger that fails, hits a limit — run record `failure.kind` is `limit-reached` and retro skipped with `limit reached` — stops or commits nothing) pushes nothing, removes any Sandcastle worktree and puts the local branch back where it was (the pull request's head, or the local Question and answer commits when resuming), ending `not-merged` with the reason recorded. The branch is never deleted. After a push, if something fails later (GitHub checks fail or time out, the base moves again, `gh pr ready` fails, or GitHub refuses the merge), what was pushed stays on `origin` and the local branch stays at the last commit pushed. A Question and its answer are kept on the local branch only.

### The merger's Questions

After a conflict, the merger first abandons the in-progress merge with `git merge --abort`, then commits its Question. After a failed check, including a failed check after resolving a conflict, it commits the Question on top of the update already on the branch. Isengard keeps that history on the local ticket branch, leaves the pull request untouched, skips the retro and records the outcome `asked`. `isengard merge` refuses the ticket while the Question is open.

`isengard answer` records the answer as for any ticket (status `ready-for-agent`, or `ready-for-planner` for a spec). Because the role that asked is the merger, resuming continues as a merge and never as the project's pipeline: `isengard answer` (`startedBy: "answer"`), `isengard run` (`"run"`) and the watch (`"watch"`) hand the ticket to the merge code. Unlike the pipeline, that doesn't need your checkout to be on the base branch or clean. When the quota is too low for the merger, `isengard answer` keeps the answer and does not start the resume, and `isengard run` or a watch skips the ticket with the reason, keeps its answer, and does not count it towards the watch's daily maximum. A plan whose merger asked on the spec resumes the same way through `isengard answer <feature>`.

`isengard merge` lets through the Question and answer commits and the committed update under a Question about a failed check. After a conflict the merger redoes the merge from the latest `origin/<baseBranch>`. After a failed check it includes the latest base if it moved and continues fixing the failed commands listed in its prompt. On Antigravity, the resume checks the merger's usual and second model (reusing the choice made by `isengard answer` or `isengard run` when handed over) and switches when only the usual model is low. The provider resumes the asking session where it can (run record `start: resumed`), or starts fresh with a `startReason` (including when Antigravity refuses a model-changed continuation).

When the merger finishes, Isengard restores the ticket status from `origin` and runs the project's check if set (for a ticket). A passing result is pushed with a comment and ends `look-again`. If the check fails, Isengard checks the base and reports whether it fails the same commands, ending `not-merged` with no second try. A failed or stopped resume keeps the local Question and answer where they were. A new Question is also kept locally and ends `asked`.

The ticket record has `startedBy: "merge"` (`answer`, `run` or `watch` for a resume), the pull request's URL, the outcome (`merged`, `look-again`, `not-merged` with `reason`, or `asked`), an optional `merge` object (`check`, `baseCheck`, `agent`) when Isengard ran the project's check during the merge, and an optional `analysis` object when analysis ran (see "Records and live status"). It records `acceptedFailure: true` when `--accept-failure` lifted a recorded failure refusal. A merge with no agent has a ticket record and no run record. The exit status is non-zero unless the pull request was merged. Git 2.38 or newer is required, and an older Git is refused up front.

After a merge, Isengard cleans up. It:

1. deletes the branch on `origin`;
2. removes the branch's Sandcastle worktree when it has no uncommitted changes;
3. fetches the base, then fast-forwards the local base: in place when it is checked out with no changes to tracked files, or by updating the ref when it isn't checked out anywhere. When the local base has diverged, or is checked out with changes to tracked files, it is left alone and a message tells you to pull;
4. deletes the local ticket branch, only once the local base contains the merge. When the local base was left alone, the local branch is kept.

A cleanup step that fails is a warning; the outcome stays `merged`.

Because the branch is gone, it no longer stops `isengard run` from taking a ticket whose `done` has not reached your local base. So `isengard run` fetches the base before choosing tickets and skips any ready ticket that is already `done` on `origin/<baseBranch>`, with the reason "done on origin/<baseBranch>; pull first". When the fetch fails it warns and carries on with what it knows. In a project that sets `featureBranch`, `isengard run` also fetches the project's base branch (warning only on failure) so `isengard tickets` counts new commits on it; and when every ticket of the feature on `origin/<feature branch>` is `done` or `wontfix` (with at least one `done`), `isengard merge` after merging the last ticket and `isengard run` when it finds nothing ready both tell you to run `isengard finish`.

## Fix

`isengard fix <feature>/<NN> [--note "<text>" | --note-file <path>] [--ignore-quota]` acts on a developer's review of a ticket's open pull request: it runs the fixer on the ticket's branch with your review comments and your note, then its retro, the project's check and (when configured) [Analysis](#analysis), pushes the commits and posts one summary comment on the pull request. The ticket is awaiting review again, as `fixed`. `<ticket>` takes the forms `isengard merge` takes. Only a developer starts a fix; `isengard run` and the watch never do.

The comments are the ones you wrote on the pull request with the account `gh` is signed in to: in threads on lines or whole files, review summaries and plain comments. Other people's comments, Isengard's own, resolved threads and a review you haven't submitted are left out. A comment is handled once a fix that had it ended `fixed`, and isn't sent again; after `check-failed` or `not-fixed` it is. A handled thread that is still open is shown to the fixer as one to leave alone, until you reply in it: then the whole thread is sent again.

The note is for anything else you want changed. `--note` and `--note-file` together are refused; an empty or whitespace-only note counts as none. The note file is read before anything else happens, and Isengard never deletes it. The note is kept in the local ticket record and nowhere else: not in a commit message Isengard makes, not in the summary comment (a line of the note of 20 characters or more that appears word for word in the fixer's report is replaced there by "Done as asked in the note."), and not in `isengard tickets`. The fixer is told never to quote it, and its retro is told not to quote it in a lesson, since a lesson it commits is pushed with the branch.

A fix is refused, before a sandbox is made, an agent started or a record written (and after checking any configured `analysis.env` credentials up front; see [Analysis](#analysis)), in this order, when:

1. the ticket doesn't exist, is a plan ("Plans can't be fixed yet.") or has a kept branch (the message points at `isengard retry`);
2. it has an open Question (the message points at `isengard answer`);
3. it has no open pull request, its branch isn't on `origin`, or `origin`'s branch isn't at the pull request's head;
4. its local branch has commits `origin` lacks ("Push them or delete the branch."); a missing local branch is created from `origin`'s, and one that is behind is fast-forwarded;
5. the branch is checked out in a worktree that isn't Sandcastle's, or in a Sandcastle worktree with uncommitted changes;
6. the pull request's comments can't be read (the message is `gh`'s, and a note doesn't lift this), or there is nothing to fix: no note, no unhandled comment of yours, and the ticket is not `check-failed`;
7. the fixer has no model for the ticket's provider (the message names the `fixer` setting to add; without a `providers` list, a fixer set to another provider than the project's counts as none), or the provider's quota is too low (see "Quota"; on Antigravity, only when both the fixer's usual model and its second model are low, reporting both reasons and the first reset); `--ignore-quota` lifts only the quota part;
8. the shared glossary is missing or (with `docker`) not visible to a container, or Docker is not ready (see "Shared glossary" and "Docker checks").

`isengard fix <feature>/<NN> --list [--json]` shows what a fix would send, without spending anything: it takes no claim, starts no session or agent, writes no record or live status, checks no quota and doesn't create or move the local branch (it fetches `origin`, which moves only remote-tracking refs). It uses the same reading and choosing as the fix, with the same handled comments, so the list is exactly what the next fix would send. The text form shows each comment to send with its label, kind, place and author, each skipped one with its reason, whether the failing check output would be sent, and the refusal a fix without a note would meet. After an answered Question of the fixer, the comments to send are the saved ones the fix carries on with; comments written since the Question are in neither list, as they wait for the fix after it. `--list` with `--note`, `--note-file` or `--ignore-quota` is a usage error (exit 2). When there is no list to show (no such ticket, a plan, a kept branch, no open pull request, `origin`'s branch missing or not at its head, or comments that can't be read) it prints the message and exits 1, with no JSON. Every other refusal goes in `refusal`, with exit 0; the quota is never one, as `--list` checks none.

`--list --json` prints one object:

```json
{
  "schemaVersion": 1,
  "ticket": "example/01-first",
  "pullRequest": { "number": 12, "url": "https://github.com/example/repo/pull/12" },
  "account": "octocat",
  "comments": [
    {
      "id": "PRRC_1",
      "kind": "thread",
      "path": "src/a.ts",
      "line": 10,
      "outdated": false,
      "author": "octocat",
      "body": "...",
      "url": "..."
    }
  ],
  "skipped": [
    {
      "id": "IC_1",
      "kind": "comment",
      "author": "someone",
      "body": "...",
      "url": "...",
      "reason": "other-author"
    }
  ],
  "checkFailing": false,
  "refusal": null
}
```

`schemaVersion` is 1 and changes only when a field's meaning changes. `kind` is `thread`, `review` or `comment`. A skipped thread comment also has `path` and `line`. The skip `reason` is `other-author`, `isengard`, `resolved` or `handled` (a comment a fix has handled, including the comments of an open thread that is left alone). `checkFailing` says whether the failing check or (when `analysis` is configured) refused analysis output would be sent. `refusal` is `null`, `"nothing-to-fix"` (the refusal a note would lift) or the message of any other refusal: an open Question, local commits `origin` lacks, a branch checked out elsewhere, no fixer model for the ticket's provider, or an Antigravity that can't run (no `agy`, or no sign-in).

A fix takes the project's claim with a session started by `fix`, so another session or watch refuses it, and writes live status with the role `fixer`. It runs one agent, in a fresh session (never the implementer's), on the ticket's provider, or on the primary provider, recorded with the usual reason in `startReason`, when that one is no longer listed. On Antigravity, when the fixer's usual model is low and its second model has enough quota, Isengard runs the fixer on its second model, logs the switch line, and records `model` and `switchedFrom` on the run record. Its prompt holds the ticket, the spec, the branch's diff against the base, your comments, labelled `C1`, `C2`, … by time with a thread's comments together, each with its path, line and the diff excerpt GitHub shows with it, the threads already handled, whether the last fix of any of these comments ended `check-failed`, the note under its own heading, labelled `N`, and, when the ticket's last check failed or (with `analysis` configured) its last analysis was refused, the latest failing output, labelled `K`: it comes from the latest ticket record that isn't `not-fixed` (or an `asked` fix), so it is sent also with a note and after an unsuccessful fix. A bare `isengard fix <ticket>` on a `check-failed` ticket runs with only `K`. The fixer ends with a report: for each label, `changed`, `no-change` or `disagreed` and an explanation. If an entry is missing or the report can't be read, Isengard asks the same session for it once on the same model; a report still incomplete ends the fix as `not-fixed`. The retro runs next on that same model. Besides its usual look back, it asks, for each comment and the note the fixer acted on, why the implementer or the reviewer did not get it right the first time, and reports what would hold for other tickets as a lesson. A retro that fails never fails the fix. Then, when the fixer committed and the project has a `check`, the check runs with its single fix-up by the fixer (recorded as a run with `checkFixUp: true`). No reviewer runs, and no commits means no check, unless the ticket is `check-failed`: then the check runs all the same and decides. When `analysis` is configured and the check did not fail, Isengard runs [Analysis](#analysis) before pushing whenever the fixer committed (or the branch has an unanalyzed newer tip after an earlier refusal), with up to two analysis fix-ups by the fixer (recorded with `analysisFixUp: true`; if `check` breaks after the first analysis fix-up, the second is spent on that check failure). Before each check fix-up and analysis fix-up, Isengard checks the fixer's quota (unless `--ignore-quota` was passed): on Antigravity it switches to the second model when only the usual model is low, continues the fixer's session on the decided model (falling back to a fresh session with `start: "fresh"` and `startReason` if Antigravity refuses after a model change), and ends the fix `not-fixed` with the combined reason when both models are low. An analysis fix-up that leaves no commit still counts towards the limit. The fixer gets any remaining fix-up on the same findings, with no repeat of the check or analysis on that commit. An unchanged refused commit stays a draft and `check-failed` without running analysis again; if analysis ends `not-analyzed`, Isengard warns locally and carries on. Low fixer quota warnings in `isengard quota --json`, the interactive provider picker, and assigned-provider checks appear for Antigravity only when both fixer models are low.

How it ends:

| Ending                                                                              | Branch                                      | Pull request                  | Outcome                      |
| ----------------------------------------------------------------------------------- | ------------------------------------------- | ----------------------------- | ---------------------------- |
| The check and analysis pass (or are not configured / analysis could not complete)   | pushed (never forced)                       | one summary comment           | `fixed`                      |
| No code change was needed                                                           | pushed only if the retro committed a lesson | one summary comment           | `fixed`                      |
| The agent fails, is stopped, the report stays incomplete, or the push is rejected   | nothing pushed, the local branch put back   | untouched                     | `not-fixed`, with a `reason` |
| The fixer asks a Question                                                           | committed on the local branch only          | untouched                     | `asked`, with the `question` |
| The check still fails after its fix-up, or analysis still refuses after its fix-ups | pushed (never forced)                       | summary comment, then a draft | `check-failed`               |

The summary comment is built by Isengard from the report: an entry per comment that links to it, the note's entry headed "From the developer's note" with the fixer's explanation, the check's result, the public analysis disposition line when analysis ran (never commands, output or reasons) and the hidden marker `<!-- isengard -->`. It never replies in threads or resolves them. The push comes first, then the comment; once the push has succeeded the fix has happened, so a comment that fails is a warning in the output and in the record, with the summary's text printed in the run's output, and the outcome stays `fixed`. After a `fixed` ending the pull request comes out of draft when the ticket's status in its file is `done` (the failed check or refused analysis was the only reason it was a draft); with `ready-for-human` it stays a draft. After `check-failed` it is made a draft (`gh pr ready --undo`). When the fixer left uncommitted changes, the check may have passed only because of them: a warning names the worktree that holds them and the pull request stays a draft. A draft change that fails (some GitHub plans can't convert to a draft) is a warning in the output and the record, and the outcome stays as it was. `not-fixed` is not `failed`: the ticket keeps the state it had before, so it never becomes `branch-kept`, and no pause is recorded when it hit a limit. Any commits it made are first kept in a local failed-branch ref, `refs/isengard/failed/<branch>/<UTC time>`, which the output names; then the local branch goes back to the commit the fix started from and its Sandcastle worktree is removed. A limit hit in the retro doesn't change how the fix ends.

**A fixer's Question.** The fixer asks a Question as any role does. Its work so far and its Question are committed on the local branch; nothing is pushed and the pull request is untouched (no comment, no draft change). The Question never quotes the note, since the branch is pushed when the fix ends. The ticket record has the outcome `asked`, with the `question`, and its `fix` object keeps the labelled comments (with their text), the note, the starting commit and what else the fix was given, so that the same fix can carry on. The retro waits until the work ends. `isengard tickets` shows the ticket as waiting for an answer, then answered.

`isengard answer <ticket>` records the answer and hands it to `isengard fix`, without the preflight that expects a new ticket branch; `isengard run` and the watch hand an answered fixer to a fix the same way, counted against the same daily cap and quota as the merger's resumes (on Antigravity, choosing between the fixer's usual and second model and handing that choice to `isengard fix`). The ticket record then has `startedBy` `answer`, `run` or `watch`. The resumed fix uses the saved comments and note: comments written since then wait for the next fix, and `--note` is refused (the note is the saved one). It resumes the fixer's agent session, or starts a fresh one when that can't be resumed (including when Antigravity refuses a model-changed continuation), adding the Question and its answer to the fix's prompt. Its answer prompt tells the fixer to read the answer, carry on, leave the ticket's status alone and never quote the note. Refusal 2 doesn't apply to a resumed fix, and refusal 4 allows the fixer's own unpushed commits: it refuses only when the local branch and origin's have diverged. When the fix ends well, a commit puts the ticket's status back to the one origin's branch has ("Restore the status of <ticket> to <status> after the fixer's Question"; the message never quotes the note), then it ends as any fix. If it fails, the commits from before the Question are put back and kept in the failed-branch ref too, counted from the asking fix's starting commit. The ticket then has the state it had before the fix that asked: `isengard tickets` and refusal 6 pass over the `asked` record of that fix as well as the `not-fixed` one, so a `check-failed` or `look-again` ticket is reported so again. A resumed fix that ends `not-fixed` isn't tried again by a watch; a developer starts it.

The ticket record has `startedBy` (`fix`, or `answer`, `run` or `watch` for a fix that carries on after its Question), the pull request's URL, the outcome (`fixed`, `check-failed`, `asked` with `question`, or `not-fixed` with `reason`), `commit` for `fixed` and `check-failed`, `check` when the check ran, `analysis` when analysis ran or the same commit still has a recorded refusal, and a `fix` object: `note` (or `null`), `comments` (the comments sent, each with `label`, `id`, `kind`, `path`, `line` and `url`; absent in older records), `report` (or `null`), `startCommit` (the ticket branch's commit the fix started from), `summaryComment` (the comment's URL, or `null`), `warnings`, `resumed: true` when the fix carried on after its Question and, when `not-fixed`, `failedRef` (the failed-branch ref that keeps its commits, or `null`). An `asked` one also keeps what the fix carries on with: each comment's text and diff excerpt, `handledThreads`, `earlierCheckFailed` and `checkFailed` (plus `question.analysisFixUpsUsed` when the fixer asked during an analysis fix-up). The exit status is non-zero unless the ticket was fixed or the fixer asked a Question (it is non-zero after `check-failed`). `isengard merge` accepts a `fixed` ticket under its usual rules. The fixer's runs don't count towards a ticket's provider (`latestTicketProvider`), as the merger's don't.

## Chat

    isengard chat <feature>/<NN | plan> [--role <role> | --conversation <id>] [--model <model>]
    isengard chat <feature>/<NN | plan> --list [--json]

Opens a read-only **follow-up chat** with a copy of a finished run's conversation in your terminal, so you can ask the agent why it did something without touching the original conversation Isengard may still resume.

- Without `--role` or `--conversation`, it lists the ticket's finished conversations newest first (even when there is only one) with each run's role, time, outcome, provider, model and approximate size, and asks for a number. Conversations that cannot be opened are shown with their reason and cannot be picked.
- `--role <role>` opens that role's latest conversation on the ticket. If that latest conversation cannot be opened, the command refuses and says why instead of falling back to an older one.
- `--conversation <id>` opens one exact conversation of that ticket. An id that does not belong to the ticket, or cannot be opened, is refused.
- `--model <model>` opens the chat with another model instead of the run's own.
- `--list [--json]` prints the ticket's conversations without opening anything or requiring a terminal. The JSON has `schemaVersion` (1), `ticket`, `working` (whether a live claim is held in the project) and `conversations`, each with `id`, `role`, `provider`, `model`, `startedAt`, `endedAt`, `outcome`, `size` (approximate token count from the last `Context window:` line in the retro's or run's log, or `null`), `canOpen`, `reason`, `continuesEarlierChat` and `models`.

Opening a chat requires a real terminal; without one the command refuses and points to `--list`. Before starting the provider's program it prints the role, run time, model, approximate size and, for Antigravity, whether an earlier chat is being continued (or that the conversation is sent on opening) without asking to confirm, then starts the program directly in the project's main folder with your terminal handed over and exits with its exit code.

For Claude Code, `isengard chat` starts `claude` with `--resume <id> --fork-session --model <model> --tools "Read,Grep,Glob" --strict-mcp-config --disallowedTools "mcp__*" --append-system-prompt <note> --system-prompt-snapshot off`, so the chat is a separate copy, can only read files (with no connected MCP services), and is told that the run is over and files in the project's main folder may have changed since the run. For a `no-sandbox` run, Claude Code saves its conversation under the ticket worktree's folder in `~/.claude/projects/` instead of the main folder's; `--list` finds it there without creating or modifying any file, and opening it puts an atomic copy under the main folder's encoded path with each entry's `cwd` pointed at the main folder (leaving the original untouched), refreshing that copy on a later chat whenever the original is newer (for example after an answered Question continued the run).

For Antigravity, `agy` cannot fork a conversation, so each run has one follow-up chat. The first time you open it, Isengard copies `<Isengard's home>/sessions/antigravity/<id>.db` atomically to `~/.gemini/antigravity-cli/conversations/<id>.db` without ever overwriting an existing file, leaving the original untouched. Opening it again keeps that file as it is, says that it continues an earlier chat (`continuesEarlierChat: true` in `--list --json`), and does not send the note again. Isengard starts `agy --conversation <id> --model <model>` with your own home and sign-in (not Isengard's) and `--settings '{"permissions":{"deny":["write_file(*)","command(*)","mcp(*)","execute_url(*)"]}}'` to make that start read-only (`--mode plan` is not used because it does not stop writes). On the first chat, the note is passed with `--prompt-interactive` as a first message asking for a one-line reply, so the conversation is sent as soon as the chat opens rather than with your first question.

A follow-up chat is not available for Codex runs yet. A follow-up chat takes no claim and leaves live status, run records and the original conversation untouched, so it works while a session or a watch is running. Isengard does not record follow-up chats, and a chat's tokens are not included in Isengard's token totals. The copy stays in the provider's own history; reopening a copy directly in the provider's program (without Isengard) is not read-only.

## Finish

    isengard finish [--skip-analysis]

Opens or refreshes the final pull request from the checked-out feature branch to the project's `baseBranch`, and prints whether it was opened, updated or already up to date together with its URL. It works on the feature of the current folder, from `origin` only: it starts no agent, takes no claim, writes no record, changes no local branch or tracked file, never pushes and never merges. Tracked files may have uncommitted changes.

Before opening or updating anything, `isengard finish` checks any configured `analysis.env` credentials up front (including with `--skip-analysis`; see [Analysis](#analysis)), fetches both the feature branch and `baseBranch` from `origin` and checks them. It refuses with a non-zero exit status and touches nothing when:

- `analysis` is configured and a credential in `analysis.env` is missing, or `.isengard/analysis.env` fails its Git or `copyToWorktree` checks;
- the project has no `featureBranch` setting, or the checked-out branch is not a feature branch (printing how to check one out or create one);
- `origin` can't be reached, or lacks the feature branch (printing `git push -u origin <feature branch>`) or the base branch;
- Git is older than 2.38 (it uses `git merge-tree --write-tree` to check for conflicts without touching the working tree);
- a ticket on `origin/<feature branch>` is neither `done` nor `wontfix` (listing every open ticket with its status), or `origin/<feature branch>` has no `done` ticket;
- merging `origin/<feature branch>` into `origin/<baseBranch>` would conflict (naming the conflicting files and printing `git fetch origin`, `git merge origin/<baseBranch>`, resolve, `git push`);
- merging would change nothing (for example, because the feature was already merged with a squash);
- `--skip-analysis` is passed in a project without `analysis` configured.

It warns and carries on when `origin/<feature branch>` is behind `origin/<baseBranch>` without a conflict, and when the local feature branch has commits that are not on `origin` (local commits are never pushed).

When `analysis` is configured, `isengard finish` next looks up any open final pull request with `gh` (so a `gh` error shows before a long analysis). Unless `--skip-analysis` was passed, it then runs [Analysis](#analysis) on the fetched commit of `origin/<feature branch>` in a separate disposable sandbox with no agent (using an existing matching package cache if present without filling one; your local folder is untouched and unpushed edits are not seen). Output streams as it runs with `analysis.env` values redacted to `***`. Afterwards it fetches `origin` a second time: if `origin/<feature branch>` moved during analysis, it refuses and tells you to run `isengard finish` again; if `origin/<baseBranch>` moved, it re-runs the ticket and merge checks.

- **`refused`:** `isengard finish` exits with status `1` and neither opens nor edits the final pull request. The message says so and tells you to fix the feature branch or add tickets, then run `isengard finish` again (it never starts an agent).
- **`not-analyzed`:** `isengard finish` warns locally and carries on, and the pull request notes that analysis was not completed.
- **`--skip-analysis`:** skips analysis and the second fetch, and the pull request notes that analysis was skipped.
- **Ctrl-C:** stops the run, removes the analysis sandbox and temporary branch, and opens or edits nothing.

When an open pull request from the feature branch to `baseBranch` already exists (including a draft or one opened by hand), `isengard finish` opens no second one. After the checks (and any analysis) pass, it reads the pull request's text and replaces only what is between the two hidden markers (`<!-- isengard:tickets:start -->` and `<!-- isengard:tickets:end -->`), keeping text before and after them, the title and the draft state untouched. When either marker is missing, it adds the ticket list with its markers at the end. When `analysis` is configured, it also updates the section between `<!-- isengard:analysis:start -->` and `<!-- isengard:analysis:end -->` with the public analysis disposition and `Review the combined diff.` (or replaces the old sentence "Isengard did not check the feature as a whole; rely on CI and a review of the combined diff." word for word when the markers are not yet present, or appends the marked section at the end). Without `analysis`, refreshing leaves any existing analysis section untouched. When nothing changed, it does not edit the pull request and reports that it is already up to date. An open pull request targeting another branch is ignored.

For a new pull request, the title uses the spec's `#` heading on `origin/<feature branch>` without a leading `Spec:`, prefixed with the `ticketKey` match or else the feature's name; without a title in the spec, the feature's name takes its place. The text names the spec's path, lists every ticket's id and title between two hidden markers (`<!-- isengard:tickets:start -->` and `<!-- isengard:tickets:end -->`) with `wontfix` tickets marked as left out, notes that each ticket was reviewed and checked on its own — and either says Isengard did not check the feature as a whole (without `analysis`) or inserts the marked analysis disposition section and asks for a review of the combined diff (with `analysis`, never disclosing commands, output or reasons) — and says to merge with a squash or a merge commit rather than "Rebase and merge".

## Tickets

    isengard tickets            # a readable list grouped by feature
    isengard tickets --json     # the same as one JSON object

A read-only view of every feature and ticket in the tickets folder, including tickets that have never run. It works out readiness as the next session would: from `.isengard/base/` and `origin/<baseBranch>` while a watch is alive (with the watch's skips), otherwise from the project folder and the local base branch. It fetches nothing and writes nothing.

A ticket can mix same-feature numbers and full ticket IDs on its `Blocked by:` line, for example `**Blocked by:** 01, csv-export/03`. Use the feature's folder name in a full ID. `csv-export/3` means the same as `csv-export/03`, and `None` or an empty line gives the ticket no blockers. A blocker must be `done` on the ref used for readiness, including the current feature branch when `featureBranch` is set.

**Waiting for you** appears just below the header when a ticket is waiting for an answer, awaiting review, check-failed or branch-kept, or when a ticket marked `ready-for-human` or `needs-triage` has all its blockers done on the base. Each row shows the ticket ID, the unfinished tickets it holds up, and its title and state (or status for `not-for-agent`). Dependencies can span several tickets and features. Only unfinished tickets count along the chain (`done` and `wontfix` are excluded), and each dependent counts once. Tickets with the most dependents come first, with ties in full list order.

The text output lists the specs waiting to be planned in a group of their own after **Waiting for you**. When `featureBranch` is set, the first line names the feature branch, the base branch and how many commits the feature branch is behind it as of the last fetch (or that the count is unknown when the base branch was never fetched); and once every ticket of the feature on `origin/<feature branch>` is `done` or `wontfix` (with at least one `done`), a line at the end tells you to run `isengard finish`.

The JSON has `schemaVersion` (10), `base` (the feature branch when `featureBranch` is set), `source` (`local` or `origin`), `providers` (the listed provider names, the primary first; the one provider when there is no list), `featureBranch` (`null` without the setting, otherwise `{ feature, into, behind, readyToFinish }`, where `into` is the base branch, `behind` is the number of commits on `origin/<into>` not yet on the feature branch or `null` when it can't be worked out, and `readyToFinish` is true when every ticket of the feature on `origin/<feature branch>` is `done` or `wontfix`, with at least one `done`) plus `waitingForYou` and `features`. `waitingForYou` is a list of `{ id, holdsUp }` in the same order as the text group. `holdsUp` lists full ticket IDs in full list order. `waitingForYou` is empty when nothing waits, and version 8 had no `waitingForYou` field. Version 7 had no `featureBranch` field. Each feature has `slug`, `specPath` (relative to the project, or `null`), `specStatus` (the spec's `Status:` line, empty when it has none, or `null` with no spec), `plan`, `planPaused` (`{ role, limit, resetsAt }` when `plan` is `paused`, `null` otherwise), `planBranch` (the branch a planning session uses, whether or not it exists) and `tickets`. Features without a spec list their tickets as before. `plan` says where the spec stands in planning, worked out from the same checkout and base as the tickets: `ready` (status `ready-for-planner`, no `issues/` folder, no plan branch), `waiting-for-answer` (the plan branch has an open Question on the spec), `answered` (its Question was answered, so `isengard answer` or `isengard plan` continues it), `paused` (a limit kept a later role from starting or finishing; the text output shows the role, limit and reset time, and `planPaused` holds them as fields), `awaiting-review` (the plan branch has commits and no open Question), `planned` (the spec's status is `planned`), or `null` when the spec isn't waiting to be planned. Version 1 had no `specStatus` or `plan`. `branch` and `planBranch` are additions, so the version stays 2. Each ticket has `id` (`<feature>/<NN>`), `path`, `title`, `branch` (the branch a session uses for the ticket, whether or not it exists), `status` (its `Status:` line), `blockedBy` (ticket ids, `<feature>/<NN>`), `ready`, `state`, `reason` (`null` when ready), `provider`, `paused`, `pullRequest` and `commitsAhead`: for a `ready` ticket, `provider` is the one `isengard run` suggests for it (the same alternation, leaving `reserve` providers out without checking quotas, in the order a session takes the ready tickets, so nothing needs working out again); for an `answered` or `paused` ticket, `provider` is the one it continues on (the same provider, or the primary when no longer listed); `null` otherwise. With one provider, every ready, answered or paused ticket shows that one. `paused` is `{ role, limit, resetsAt }` (`limit` and `resetsAt` are `null` when unknown) for a `paused` ticket, and `null` otherwise. `pullRequest` is the draft pull request link from the latest ticket record for a `check-failed` ticket, and `null` otherwise. `commitsAhead` is the number of commits on the branch beyond the base (`git rev-list --count <base>..<branch>`, the base being `origin/<baseBranch>` while a watch is alive) for a `branch-kept` ticket, `null` when git could not count them, and `null` for every other state. `lastFix` is `{ outcome, reason, failedRef }` when the ticket's latest record is a fix: after a successful one `outcome` is `fixed` and `reason` and `failedRef` are `null`; after an unsuccessful one `outcome` is `not-fixed`, `reason` says why and `failedRef` is the ref that keeps its commits (`null` when there is none). It is `null` otherwise; it never carries the developer's note. Version 6 had no `lastFix` field. A `not-fixed` record never changes a ticket's state; after `fixed` the state is `awaiting-review`. Version 5 had no `branch-kept` state or `commitsAhead` field. Version 4 had no `check-failed` state or `pullRequest` field. Version 3 had no `paused` state or field (`planPaused` is part of version 4). Version 2 had no `providers` or `provider`. `isengard tickets` reads the records and local branches only and makes no network calls. `state` is one of:

- `ready`: a session would run it.
- `answered`: its Question was answered, so a session resumes it (`ready` is true, `reason` is `null`).
- `paused`: a limit kept a later role from starting or finishing; the text output shows the role, limit and reset time, and `paused` holds them as fields (`ready` is true, `reason` is `null`), also while a watch is alive and waiting for its reset.
- `check-failed`: its branch exists and its latest ticket record ended `check-failed`; the text output shows the state and the draft pull request link, and `pullRequest` holds the link (`ready` is false), also while a watch is alive.
- `blocked`: a blocker is not done on the base ("blocked by 04").
- `waiting-for-answer`: its Question is open ("waiting for an answer").
- `awaiting-review`: its ticket branch exists with a pull request to review. When the ticket's last outcome in the records is `look-again` (a merge updated the branch and stopped), it stays here, with the reason "look again and merge once more".
- `branch-kept`: its branch exists, no pull request was opened, and its latest ticket record ended `failed` ("failed after committing") or `blocked` ("stopped without finishing or asking", with the status it ended with). The reason gives the branch and its commit count (`commitsAhead`; left out when git could not count) and says to run `isengard retry <ticket>` to start over. `isengard run` and the watch skip it with the same reason, and it stays `branch-kept` while a watch is alive. A branch with no such record stays `awaiting-review`.
- `skipped`: left out with the reason the session logs, or the watch's "needs a human after failed; ..." (only while a watch is alive).
- `done`: its status is `done` on the base.
- `not-for-agent`: any other status, such as `ready-for-human` or `needs-triage`.

### Ticket and feature estimates

Schema 10 adds `size`, `estimate` and `estimatesByProvider` to each ticket and `estimate` to each feature. Here is an excerpt with one ready ticket and one blocked ticket.

```json
{
  "schemaVersion": 10,
  "providers": ["claude-code", "codex"],
  "features": [
    {
      "estimate": {
        "estimatedCount": 1,
        "totalCount": 2,
        "durationMin": { "low": 14, "median": 17, "high": 20 },
        "outputTokens": { "low": 22000, "median": 25000, "high": 28000 },
        "totalTokens": { "low": 5657000, "median": 6410000, "high": 7163000 }
      },
      "tickets": [
        {
          "state": "ready",
          "provider": "claude-code",
          "size": { "label": "medium", "estimatedLines": 250 },
          "estimate": {
            "provider": "claude-code",
            "model": "opus",
            "method": "model",
            "sampleSize": 6,
            "durationMin": { "low": 14, "median": 17, "high": 20 },
            "outputTokens": { "low": 22000, "median": 25000, "high": 28000 },
            "totalTokens": { "low": 5657000, "median": 6410000, "high": 7163000 },
            "failureRate": 0,
            "reworkRate": 0.3333333333333333,
            "reviewerCorrectionSize": null
          },
          "estimatesByProvider": {
            "claude-code": {
              "provider": "claude-code",
              "model": "opus",
              "method": "model",
              "sampleSize": 6,
              "durationMin": { "low": 14, "median": 17, "high": 20 },
              "outputTokens": { "low": 22000, "median": 25000, "high": 28000 },
              "totalTokens": { "low": 5657000, "median": 6410000, "high": 7163000 },
              "failureRate": 0,
              "reworkRate": 0.3333333333333333,
              "reviewerCorrectionSize": null
            },
            "codex": null
          }
        },
        {
          "state": "blocked",
          "size": { "label": "large", "estimatedLines": 750 },
          "estimate": null,
          "estimatesByProvider": null
        }
      ]
    }
  ]
}
```

- `size` is `{ label, estimatedLines }` for a valid Size field, or `null` when the field is missing or invalid. A bare label has `estimatedLines: null`.
- `estimatesByProvider` has one entry for every configured provider, including reserve providers, when the ticket is `ready`, `paused`, `answered`, `waiting-for-answer`, `branch-kept` or `skipped` and the pipeline includes an `implementer`. For all other tickets the field is `null`. Each entry is `null` when that provider has fewer than five comparable pipelines that ended `done` or `ready-for-human` with valid elapsed times. The ticket's `estimate` is the entry for its assigned or suggested `provider`, or `null` when the ticket has no provider.
- Isengard uses the project's own history, capped at the 50 most recent matching pipelines. It matches the implementer's provider and model after ticket-size routing. `model` can be `null` when the implementer uses the provider's default. With a check configured, Isengard matches records where a check ran. Without a check configured, it matches records without a check. It uses ticket pipelines started by `run`, `watch` or `answer`, including legacy pipelines without a recorded starter. `sampleSize` counts the comparable finished pipelines used for duration.
- Each range has numeric `low`, `median` and `high` values. A `model` range uses the 20th, 50th and 80th percentiles of the comparable values. A `curve` scales the range to the expected changed lines when there is a target line count and at least eight usable samples with varying line counts. For a bare label, the target is the median of at least three positive historical line counts in that size bucket. With fewer counts, the defaults are 75 lines for `small`, 300 for `medium` and 800 for `large`. The ticket's `method` describes its duration range. Token ranges are fitted separately and can be `null` when fewer than five samples have positive usage for that metric. Token counts sum runs and their retros across the pipeline. `totalTokens` includes input, output, cache reads and cache writes.
- Risk rates are ratios from 0 to 1, each `null` when its sample has fewer than five tickets. `failureRate` counts unsuccessful ticket outcomes, excluding pauses, Questions, quota limits, runs that did not start and stopped runs. `reworkRate` counts finished pipelines where the reviewer committed. It uses the ticket's size bucket if at least five comparable reviewed pipelines are in that bucket, or all comparable reviewed pipelines otherwise.
- `reviewerCorrectionSize` is a nonnegative number or `null` emitted on every ticket estimate (including each non-null entry of `estimatesByProvider`). It uses the same comparable group already chosen for `reworkRate` (a sparse correction sample in a size bucket never widens the group on its own). Each reworked pipeline in that group contributes one total: added plus deleted lines across the unique work `commits` (excluding `retro.commits`) of its built-in `reviewer` Run records, using the exclusions for the configured tickets directory, `.scratch/`, lockfiles, binaries and historical `linguist-generated` attributes. Complete zero-line corrections count toward the minimum of five; a missing reference on a committed reviewer run, a missing commit object or an unreadable commit leaves that ticket's correction size unknown without removing it from `reworkRate`. With at least five complete totals, Isengard returns their median (the midpoint of the two middle values for an even sample, at full precision); otherwise it emits `null`.
- A feature estimate combines ranges for the remaining agent tickets that have estimates. `estimatedCount` counts those tickets and `totalCount` counts all remaining agent tickets, including blocked tickets. The feature's `estimate` is `null` when none have estimates. Each total adds the medians and combines the distances to the bounds in quadrature. A feature token range is `null` if any contributing ticket lacks that range. Palantír shows the counts when only part of the feature has estimates.

After an Isengard upgrade, estimates appear as soon as the project has enough comparable history, including records from before the upgrade. For comparable pipelines that ended `done` or `ready-for-human` and lack `changedLines`, Isengard measures available commits from their Run records, including retro commits, in local Git at read time. Reviewer correction sizes are measured in the same shared Git batch from built-in `reviewer` Run record `commits`. Missing commits are skipped for whole-ticket backfill (and leave an affected ticket's correction size unknown), and the records stay append-only. The terminal text listing stays the same. Palantír continues to list tickets from older Isengard versions, with size and estimates available from schema 10 onward.

## One pull request per feature

When a project sets `featureBranch` (see [Feature branches](#feature-branches)), each feature collects its spec, plan and tickets on its own feature branch and reaches the base branch in one final pull request. The examples below use a project folder `shop`, base branch `main`, pattern `"feature/{feature}"` and feature `csv-export`.

### Start to end

1. Create the feature branch from `origin/main` and push it so ticket and plan pull requests have a branch to go into:

   ```sh
   git fetch origin
   git switch -c feature/csv-export --no-track origin/main
   git push -u origin feature/csv-export
   ```

   `--no-track` stops Git from making the new branch follow `origin/main`; `-u` makes it follow `origin/feature/csv-export` instead.

2. Write the spec (`.scratch/csv-export/spec.md` by default, plus any `CONTEXT.md` or `docs/adr/` changes for the feature), commit it on the feature branch and push:

   ```sh
   git add .scratch/csv-export/spec.md
   git commit -m "Add csv-export spec"
   git push
   ```

3. Split the spec into tickets (see [Planning](#planning)), review the plan pull request into `feature/csv-export`, and merge it (see [Merge](#merge)):

   ```sh
   isengard plan csv-export
   isengard merge csv-export/plan
   ```

4. Work through the tickets (see [Tickets](#tickets), [Run](#run), [Watch](#watch), [Fix](#fix) and [Merge](#merge)). Each ticket gets its own pull request into `feature/csv-export`, and a blocker counts as done once its pull request is merged there:

   ```sh
   isengard tickets
   isengard run                  # or: isengard watch
   isengard fix csv-export/01    # if a ticket pull request needs changes
   isengard merge csv-export/01
   ```

5. Once every ticket is `done` or `wontfix` on `origin/feature/csv-export`, Isengard tells you the feature is ready. Open the final pull request into `main` (see [Finish](#finish)). When `analysis` is configured, `isengard finish` analyzes `origin/feature/csv-export` before opening it (pass `--skip-analysis` to open without running analysis):

   ```sh
   isengard finish
   ```

6. Whoever decides for the project reviews and merges the final pull request on GitHub, then you delete the feature branch (see [Merging and cherry-picking](#merging-and-cherry-picking)).

### Several features at once

Isengard works on the feature branch checked out in the current folder (or the one a [Watch](#watch) started on). To work on several features at once, give each its own Git worktree next to `shop`:

```sh
git fetch origin
git worktree add --no-track -b feature/csv-export ../shop-csv-export origin/main
cd ../shop-csv-export
git push -u origin feature/csv-export
```

If `feature/csv-export` already exists on `origin`, create the worktree from it instead after `git fetch origin`:

```sh
git worktree add ../shop-csv-export feature/csv-export
```

Each worktree is a project folder of its own, with its own claim, live status, watch and records, and Palantír shows it as its own project. Keep four things in mind:

- **Gitignored files:** a new worktree starts with tracked files only. Copy or install the ignored files the project needs, such as `node_modules` (or run `npm install`), `.env`, `.sandcastle/.env` (see [Credentials](#credentials)), `.isengard/config.local.json` (see [Per-machine settings](#per-machine-settings)) and, if used, `.isengard/analysis.env` (see [Analysis](#analysis)).
- **Container image:** with `docker` or `podman`, the image is named after the folder, so give the one you already built the worktree's name too: `docker tag sandcastle:shop sandcastle:shop-csv-export` (or `podman tag`).
- **Run history:** `.isengard/` (run records, ticket records and live status; see [Records and live status](#records-and-live-status)) lives inside the worktree folder and is gone when you remove the worktree. Role lessons and setup issues live in [Isengard's home](#isengards-home) and stay.
- **Shared quota:** all sessions and watches across worktrees draw from the same provider accounts and share one [Quota](#quota).

### Bringing in the base branch

`isengard tickets` shows how many commits behind `main` the feature branch is as of the last fetch (`run`, `watch` and `finish` fetch `main` too). `isengard merge` only merges tickets and plans into the feature branch; bringing `main` into the feature branch is up to you.

Always **merge** `origin/main` into the feature branch — never rebase it. Open ticket branches are built on the feature branch's commits, and rebasing rewrites their base. Do it preferably while no ticket pull request is open, so open ticket pull requests don't need an extra merge pass afterwards:

```sh
git fetch origin
git merge origin/main
# resolve any conflicts and commit
git push
```

### Changes asked for in the final review

`isengard fix` works on ticket pull requests only, not on the final pull request.

- **Small changes:** commit them directly on `feature/csv-export` and run `git push`. The open final pull request picks them up automatically. When `analysis` is configured, run `isengard finish` again afterwards: until then the pull request still shows the analysis of the earlier commit.
- **Larger changes:** add new ticket files under `.scratch/csv-export/issues/` (or the same path in your own [tickets folder](#the-tickets-folder)) on `feature/csv-export`, commit and push them, run them (`isengard run` or `isengard watch`) and merge their pull requests into `feature/csv-export`. Then run `isengard finish` again (see [Finish](#finish)): it refreshes the ticket list (and, when `analysis` is configured, re-analyzes `origin/feature/csv-export` and refreshes the analysis section) in the open final pull request and keeps any text you wrote outside the markers.

### Merging and cherry-picking

Merge the final pull request on GitHub with **Squash and merge** or **Create a merge commit** — never **Rebase and merge**. Both keep the feature as one commit on `main` that can be reverted or cherry-picked as a whole; rebasing replays each ticket's commits separately onto `main`.

To cherry-pick the merged feature onto another branch, switch to that branch and run:

```sh
git cherry-pick <commit>        # after Squash and merge
git cherry-pick -m 1 <commit>   # after Create a merge commit
```

In the second command, `<commit>` is the merge commit on `main` and `-m 1` picks `main` (the first parent) as the baseline.

After the final pull request is merged, delete the feature branch. Use `-D` because Git does not treat a squash-merged branch as merged into `main`:

```sh
git switch main
git pull
git branch -D feature/csv-export
git push origin --delete feature/csv-export   # if GitHub did not delete it
```

If you used a Git worktree, stop any watch running in it (`isengard stop`), leave that folder, remove the worktree (pass `--force` if untracked files remain) and delete the branch:

```sh
cd ../shop
git worktree remove ../shop-csv-export
git branch -D feature/csv-export
git push origin --delete feature/csv-export   # if GitHub did not delete it
```

### Holding a feature back, dropping it, or shipping part of it

Because nothing reaches `main` until the final pull request is merged, none of these requires reverting commits on `main`:

- **Holding a feature back:** stop any session or watch (`isengard stop`), push your local commits (`git push`), and leave the feature branch where it is. Switch to `main` or another feature branch and come back to `feature/csv-export` when you are ready.
- **Dropping a feature:** stop any session or watch, close any open pull requests (the final pull request and any open ticket pull requests), switch off the branch (or leave and remove the worktree if you used one), and delete the feature branch and any remaining ticket branches locally and on `origin`:

  ```sh
  git switch main                               # if feature/csv-export is checked out here
  git branch -D feature/csv-export
  git push origin --delete feature/csv-export
  ```

- **Shipping part of a feature:** mark the tickets you are leaving out as `Status: wontfix` on `feature/csv-export`, adjust the feature's `spec.md` to match what ships, commit and push, then run `isengard finish`. Tickets marked `wontfix` don't hold back `isengard finish` and are marked as left out in the final pull request.
- **Glossary and decision changes:** edits to `CONTEXT.md` or `docs/adr/` committed on the feature branch are held back (or dropped) along with the feature. If the rest of the project needs them sooner, copy or cherry-pick those commits onto `main` on their own.

### Starting to use it in an existing project

1. **Finish features already in progress first:** their specs and tickets live on `main`, so finish and merge them before turning `featureBranch` on.
2. **Commit the setting to `main` before cutting the first feature branch:** add `"featureBranch": "feature/{feature}"` to `.isengard/config.json` on `main`, commit and push it first, so every feature branch starts with it.
3. **Remove any `baseBranch` override from `.isengard/config.local.json`:** if you previously set `baseBranch` locally as a per-feature workaround, remove it so `baseBranch` stays `main` for the final pull request.
