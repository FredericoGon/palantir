# Running Isengard in a Docker sandbox

Docker is optional: `bwrap` is the default and needs none of this. Use this on a machine where `bwrap` is not available (macOS) and where the organisation forces Claude Code's own sandbox on. That sandbox cannot nest inside `seatbelt`, so every agent shell command fails with `sandbox_apply: Operation not permitted`. A Docker container does not have the problem. Do not try to switch Claude Code's sandbox off.

## Per-machine settings

`antigravity` needs `bwrap` (Linux or WSL2), so on such a machine only `claude-code` runs. Put the machine's choice in the gitignored `.isengard/config.local.json` (see the engine README), and keep the committed `.isengard/config.json` neutral:

    { "sandbox": "docker", "providers": [{ "name": "claude-code" }] }

A project that is private and only ever runs on such machines may put the same keys in `config.json` instead.

## One-time setup per machine

1. Start the Docker engine (Colima: `colima start`; its socket is `~/.colima/default/docker.sock`).
2. Run `claude setup-token` once. Put `CLAUDE_CODE_OAUTH_TOKEN=<token>` in the project's gitignored `.sandcastle/.env`, and copy the same file to each project. Never print, read back or commit it. Check it with `grep -c CLAUDE_CODE_OAUTH_TOKEN .sandcastle/.env` (expect `1`). Without it a run fails with "Not logged in".

## One-time setup per project

1. From this repo's `docs/sandbox/` folder, copy [`Dockerfile.template`](../sandbox/Dockerfile.template) to the project's `.sandcastle/Dockerfile` and [`gitignore.template`](../sandbox/gitignore.template) to its `.sandcastle/.gitignore`. Palantír itself already has both. Create `.sandcastle/ca-certs/.gitkeep` and commit it, so that the `COPY` works on a fresh clone.
2. If the network intercepts TLS, copy the corporate CA bundle to `.sandcastle/ca-certs/org-ca-bundle.crt`. The folder is gitignored; the bundle must never be committed, and its file name stays generic in public repos. Without it, `npm install` in the container fails with `SELF_SIGNED_CERT_IN_CHAIN`.
3. Build the image from the project root: `docker build --build-arg AGENT_UID=$(id -u) --build-arg AGENT_GID=$(id -g) -t sandcastle:<project> .sandcastle`. The user ID must be your own: Isengard refuses an image built with another one before it starts anything, and gives this command with the image's name. The name is `sandcastle:` plus the project's folder name, and the build context is `.sandcastle/`, so `COPY` paths are relative to it. The image is about 2 GB and the first build is slow.
4. Check it: `docker run --rm --entrypoint npm sandcastle:<project> ping` prints `PONG`.

## Package cache

Docker needs `tar` inside the image to pack and unpack the [package cache](../../engine/README.md#package-cache). The `node:22-bookworm` base image in [`Dockerfile.template`](../sandbox/Dockerfile.template) already has it, so images built from the template need no rebuild for the package cache.

The package cache ships in a minor Isengard release. Upgrade Isengard on every machine that runs the project before adding `"packageCache": true` to the config. Older versions reject the key.

## What Isengard checks by itself

Before `run`, `answer`, `plan`, `merge`, `fix` or a watch starts an agent, Isengard checks, in this order, that the Docker engine answers, that the image `sandcastle:<project>` exists, that it was built for your user ID, and, for Claude Code, that `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY` is declared in `.sandcastle/.env` with a value (there, or in your environment when it is left empty there). At the first problem it stops before any branch is cut or token spent, and says what to do: start Docker, or run the build command of step 3 above with the image's real name, or set the token. It never prints a token's value, and it does not test whether the token still works: an expired one still fails with "Not logged in". `isengard answer` still records the answer first, then says why nothing was started; run Isengard again once Docker is ready. A watch keeps running, prints the message and tries again at its next check, without counting the tickets as started. See "Docker checks" in the engine README.

## Known problem: commondir

Sandcastle keeps a file `.git/commondir` in the repository and mounts it read-only into the container. Sometimes an empty directory is left at that path instead, and every Git command in the main repository then fails with `failed to read .git/commondir: Is a directory`. The likely cause is Docker, which creates a directory when it does not find the file it should mount, but this has not been reproduced with a real container.

Isengard handles it: before and after each run it removes the directory when it is empty, and says so in the log. It also reads the run's commits itself, so the run is no longer recorded as `no-commits` when the agent did commit. If the commits cannot be read at all, the ticket ends as `failed` and its branch is kept.

With Isengard 0.13.0 or older, check `git log <base>..<branch>` before trusting a `no-commits` result. If Isengard does not start because of this error, remove the directory (`rmdir .git/commondir`) and run again.
