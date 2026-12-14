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
3. Build the image from the project root: `docker build --build-arg AGENT_UID=$(id -u) --build-arg AGENT_GID=$(id -g) -t sandcastle:<project> .sandcastle`. The user ID must be your own: Isengard refuses an image built with another one (`UID mismatch: image ... was built with UID 1000, but the expected UID is 502`). The name is `sandcastle:` plus the project's folder name, and the build context is `.sandcastle/`, so `COPY` paths are relative to it. The image is about 2 GB and the first build is slow.
4. Check it: `docker run --rm --entrypoint npm sandcastle:<project> ping` prints `PONG`.

## Checking a run

Always check `git log <base>..<branch>` before trusting a `no-commits` result. See "Known problem: commondir" below.

## Known problem: commondir

Sandcastle (0.15) creates a file `.git/commondir` (containing `.`) in the repository and mounts it read-only into the container. A git error `failed to read .git/commondir: Is a directory` means that something left a directory at that path. A run that then fails in its post-run git step is recorded as `no-commits` although the branch and the commit exist.

Tracked in https://github.com/FredericoGon/palantir/issues/120. Not yet reproduced: a throwaway repository with that file present or absent, mounted into a Colima container, left a file or nothing, never a directory. Until the cause is found, look at `git log <base>..<branch>` before trusting `no-commits`, and if `.git/commondir` is a directory in the main repository, remove it (`rmdir .git/commondir`) and re-run.
