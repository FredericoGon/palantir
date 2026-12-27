# Spec: each project has a package cache

**Status:** ready-for-planner

It builds on ADR 0027 (agents never write to the package cache), ADR 0008 (a watch works from its own checkout), ADR 0013 (a session claims its project) and ADR 0016 (the check). It uses the terms Package cache, Check, Session, Claim, Watch, Feature branch and Provider in `CONTEXT.md`. It comes from idea #306.

## Problem Statement

Every sandbox starts with no downloaded packages. A developer whose project uses uv, Maven, Gradle or npm therefore pays for the same downloads in every sandbox: up to 350 MB and about 3 minutes for one project's check.

It also costs quality. The first command can pass an agent's command timeout or look stuck, and agents have then skipped tests that need the real tools.

## Solution

A project adds `"packageCache": true` to its Isengard config. Isengard then keeps the packages that the project's `setup` and check download on the developer's machine, and gives each new sandbox its own copy before `setup` runs.

Isengard fills the cache itself, from the base branch, in a sandbox with no agent. It fills it again when the project's packages change there. Agents can read the cache but never change it.

A problem with the cache never stops work: Isengard warns, and the sandbox downloads what it needs, as today. A project without the setting works exactly as before.

## User Stories

1. As a developer, I turn the cache on with one line in the project's config, so that sandboxes stop downloading the same packages.
2. As a developer, I can trust that no agent changes a package that a later ticket or a merge's check uses.
3. As a developer, I don't have to refill the cache when the project's packages change, so that it stays useful without my attention.
4. As a developer, I am told when a fill starts and why, because the session then starts some minutes later.
5. As a developer, I see my session go on when a fill fails, with a warning that says why and how to try again.
6. As a developer, I press Ctrl-C during a fill and the session stops, with nothing left half filled.
7. As a developer, I find the cache in one folder, which I can delete at any time.
8. As a developer, I know that the cache holds only downloaded packages, never a settings file or a sign-in.
9. As a developer using Docker, I get the same behaviour as with `bwrap`.
10. As a developer with another sandbox, I am told that the setting has no effect, and my session goes on.
11. As an agent, I run the project's check without waiting for its tools to download, so that I don't skip tests.
12. As a developer whose project doesn't set it, I notice no change.

## Implementation Decisions

### 1. The setting

- **New optional key `packageCache`** in `.isengard/config.json`: a boolean, `false` by default. Another type is refused when the config loads, as for `retro`. `config.local.json` replaces it, as it does every other key.
- It works with the sandboxes `bwrap` and `docker`. With any other, each session that would use it says once that `packageCache` has no effect in that sandbox, and goes on without it.
- A project with neither `setup` nor `check` has nothing to fill the cache with. The session says so once and goes on.

### 2. Where the cache is

- In the project folder, at `.isengard/package-cache/`. Isengard's own `.gitignore` in `.isengard/` already keeps everything there out of Git. The path always starts at the project folder where the command runs, never at a ticket's worktree or a watch's own checkout (`.isengard/base/`).
- This place was chosen over Isengard's home because the folder then says which project it belongs to, and because Docker on macOS can already read the project folder. Two clones of a project have two caches.
- It holds one folder for each complete fill, with one uncompressed `tar` archive per tool, and `state.json`. The state names the folder in use, the fingerprint it was filled for (section 3), the base commit, the date and the size, and the last failed fill with its fingerprint, reason and date.
- `state.json` is written to a temporary file and renamed, so that a stopped fill never leaves half a cache in use. After a successful fill, Isengard deletes every other folder there. The session's claim makes sure that no other session of the project uses them.
- A `state.json` that is missing, can't be read or isn't valid, and an archive that is missing, all mean that there is no cache.

### 3. When Isengard fills it

- **The base commit** is `origin/<base>` as last fetched, or the local base branch when there is no `origin`. With `featureBranch` set, the base is the project's own base branch (`Feature.into`), not the feature branch. `run`, `plan`, `merge`, `fix` and `watch` all use this one rule, so that they agree on whether the cache is current.
- **The fingerprint** is a hash of: the path and Git blob id of every file in the base commit that lists packages, the config's `setup` and `check`, the sandbox's name, and a version number for the cache's own format.
- The files that list packages, in any folder of the project:

  | Tool | Files |
  |---|---|
  | uv | `uv.lock`, `uv.toml`, `pyproject.toml`, `requirements*.txt` |
  | Maven | `pom.xml`, `.mvn/extensions.xml`, `.mvn/wrapper/maven-wrapper.properties` |
  | Gradle | `*.gradle`, `*.gradle.kts`, `*.versions.toml`, `gradle.properties`, `gradle.lockfile`, `gradle-wrapper.properties` |
  | npm | `package.json`, `package-lock.json`, `npm-shrinkwrap.json` |

- Isengard compares blob ids, not what changed inside a file. A new version number in `package.json` therefore causes a fill too. This is accepted: it is rare, and simpler than reading each format.
- It fills the cache when the fingerprint differs from the one in use, or when there is no cache. When the last failed fill has the same fingerprint, it doesn't try again: the session goes on with the cache in use, or with none, and one line says so.
- **At what point:** after every check that can refuse the session (provider, quota, glossary, Docker), once its live status has started and Isengard handles Ctrl-C, and before the first ticket's branch or record. The session holds its claim by then. It fills only when the session will open a sandbox:
  - `run`, also from a watch: before the first ticket, when there is at least one to take.
  - `plan` and `fix`: before the agent's sandbox.
  - `merge`: before the first sandbox of the merge, whether for the merger or for the check. A merge that needs neither doesn't fill.
  - `answer` starts nothing of its own. The run, merge or fix that carries on does it.
- A dry run never fills. A follow-up chat has no sandbox, so it doesn't use the cache.
- A merge or fix that carries on inside a run asks again. It finds the cache current, or the failure recorded, and goes on at once.

### 4. How a fill works

- A new adapter in `engine/src/adapters/` does the work. The fingerprint, the file patterns, the folder list, the state's format and the messages go in a new module in `engine/src/core/`, without I/O.
- It follows `checkBaseCommit` in `adapters/base-check.ts`: a temporary branch `isengard/package-cache-<id>` at the base commit, a sandbox from `openCheckSandbox` with no agent, `closeDiscarding`, and the branch deleted whatever happens. The sandbox gets `copyToWorktree` as usual, and not the old cache: each fill starts from nothing.
- The sandbox opens without `setup`. The fill then runs the `setup` commands itself, through the same runner as the check, so that a stop or a timeout (20 minutes for each command, as for the check) ends them.
- **`setup`** runs in order. A command that fails or times out ends the fill as failed.
- **`check`** then runs every command, also after one fails or times out, because the next may download more. Their results don't fail the fill. When one fails, the log says that the cache may be incomplete, and that deleting its folder makes Isengard fill it again.
- **What is kept**, below the sandbox's home:

  | Tool | Folders |
  |---|---|
  | uv | `.cache/uv` |
  | Maven | `.m2/repository`, `.m2/wrapper` |
  | Gradle | `.gradle/caches/modules-2`, `.gradle/wrapper/dists` |
  | npm | `.npm/_cacache` |

  Nothing beside them is kept: not `.m2/settings.xml`, `.gradle/gradle.properties` or `.npmrc`. A tool that a project points at another folder isn't cached. A folder that isn't there is skipped, and one that is a symbolic link is skipped too.
- **Gradle's own lock files** (`*.lock` and `gc.properties`) are left out, as Gradle asks when its cache is copied.
- **The project's own Maven artifacts are left out.** `mvn install` puts them in the same folder as the downloads, where an old copy could hide a mistake in a ticket's build. Maven's `_remote.repositories` file beside each artifact names the repository it came from. A version folder whose file names no repository for any artifact isn't a download.
- **The limit is 2 GB** for one project's cache, measured in the sandbox before anything is packed. Over it, the fill has failed, with the size in the reason.
- The sandbox packs one archive per tool, with paths relative to its home, into a folder in the worktree with a random name. Isengard moves each archive into the new cache folder on the host, only when it is a regular file, and then switches `state.json` to it.
- A fill that kept nothing is still complete: `state.json` records it with no archives, so that it isn't repeated each session.
- **A failed fill** is recorded in `state.json`, with its reason. This covers a sandbox that doesn't start, a `setup` command that fails, a result over the limit, and an error while packing or moving. The cache in use stays.
- **A stop** ends a fill at once, also on the first Ctrl-C of a run, because no ticket is at work yet. The session then ends as it does when stopped before its first ticket. A stopped fill isn't recorded as failed, so the next session starts it again.

### 5. How a sandbox gets its copy

- `buildSandbox` and `buildSandboxWithoutAgent` in `engine/src/agents.ts` mount the folder in use read-only: at its own path for `bwrap`, which can mount nowhere else, and at `/home/agent/.isengard-package-cache` for `docker`. The rest of `.isengard/package-cache/` isn't mounted.
- `createReadySandbox` in `adapters/ready-sandbox.ts` unpacks each archive into the sandbox's home before the first `setup` command. Every sandbox goes through it: pipeline roles, planner, merger, fixer, the merge's check and the check of the base alone.
- It unpacks only when the provider is `bwrap` or `docker` and a cache was mounted. In a sandbox on the host it would write into the developer's own home.
- An archive that can't be unpacked, for example because the disk is full or the image has no `tar`, doesn't fail the sandbox. That tool's folders are removed, the others are kept, and Isengard warns once per session.
- The copy goes away with the sandbox. Nothing is ever copied back from a sandbox that ran an agent, or from one on a ticket or feature branch.
- Role files and prompts don't change. Agents don't need to know about the cache.

### 6. What Isengard says

- When a fill starts: that it fills the package cache from the base branch, why (there is none, or the packages, `setup` or `check` changed), and that this can take some minutes and happens only then.
- When it ends: how long it took, the size, and the tools it holds.
- When it fails: the reason, whether the session goes on with the previous cache or with none, that Isengard tries again when the packages, `setup` or `check` change, and the folder to delete to try sooner.
- These are log lines only. Run records, the live status and `isengard tickets --json` don't change. The time of a fill isn't part of any ticket's time.

### 7. Documentation

- `engine/README.md` describes the key, what is kept, when it fills, the limit, the folder, and what happens on failure. The section on Maven and Gradle downloads, which says that each new sandbox starts empty, points to it.
- `docs/agents/docker-sandbox.md` says that the image needs `tar`, which the template's base image has.

## Testing Decisions

The main seam is the commands, as in the existing engine tests: a throwaway Git repo with fake agents, a fake publisher and a sandbox made for tests. The project's `setup` and `check` are small scripts that write files into the download folders. No test needs the network.

- **Setting:** refused values, the local file replacing the committed one, no line and no folder without the key, one line with another sandbox, and one line with neither `setup` nor `check`.
- **Fingerprint and folders:** unit tests for each file pattern, files in subfolders, a change in `setup`, in `check` and in the sandbox, and a change in any other file, which changes nothing.
- **When it fills:** the first session fills and the second doesn't; a changed lock file on the base fills again; the same change on a ticket or feature branch doesn't; a merge that needs no sandbox and a dry run don't. `run`, `plan`, `merge`, `fix` and a watch are each covered, and a watch's cache is in the project folder.
- **What a fill keeps:** the listed folders only. A settings file and a sign-in placed beside them are absent from every archive. A failing check still fills; a package that is gone from the base is gone after the next fill.
- **Failure:** each reason in section 4 leaves the previous cache in use, warns and lets the ticket finish. The next session doesn't try again, and does after the folder is deleted.
- **Stop:** Ctrl-C during `setup` and during `check` leaves no branch, worktree or folder behind, no ticket record and no recorded failure.
- **Unpacking:** the copy is there before `setup`; a broken archive warns and doesn't fail the sandbox; a sandbox on the host never gets one.
- **Read-only, with a real `bwrap`** where it is installed: a command in an agent's sandbox can't write to the archives, and what it changes in its copy isn't in the next sandbox. Like the other real `bwrap` tests, these keep their folders out of `/tmp`.
- **Maven's `_remote.repositories`:** fixtures come from real Maven output, for a downloaded and an installed artifact, scrubbed.
- **By hand, before the release:** a real session in a project for each of uv, Maven, Gradle and npm, with the time of the check in a sandbox with and without the cache. Maven and uv also in Docker. Gradle's measurements in idea #306 were not made with exactly the folders above, so its result decides whether they are enough.

## Out of Scope

- A cache shared between projects or machines.
- Other tools, such as pnpm, Yarn, pip or Cargo, and other downloads, such as the Python versions uv installs or Gradle's Java toolchains.
- A list of folders in the config.
- `podman`, `seatbelt` and sandboxes on the host.
- A command that fills, shows or deletes the cache.
- A configurable size limit.
- Showing the cache or a fill in Palantír.
- Turning it on by default.

## Release and Upgrades

Ships in a minor version of Isengard. No project needs a config change. A project that sets the key needs the new version on every machine that runs it, because older versions refuse unknown keys. A Docker image built from the template needs no rebuild.
