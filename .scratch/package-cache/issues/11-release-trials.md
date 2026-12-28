# 11: Measure real package cache sessions before release

**What to build:** Have a human compare actual check times with and without the package cache in real sessions for uv, Maven, Gradle and npm, and repeat for Maven and uv in Docker. Use the built Isengard and `docs/agents/docker-sandbox.md` for Docker. Inspect the Gradle result specifically with `.gradle/caches/modules-2` and `.gradle/wrapper/dists`, because the earlier measurements used a different folder list. Record scrubbed results and a human decision on whether those folders are sufficient before releasing the feature. Use `docs/releasing.md` for the minor Isengard release and its approval. Existing projects can leave their config as it is. Any project opting in upgrades every machine before adding the key. Docker images from the template need no rebuild. Covers the manual checks for stories 1, 8, 9 and 11.

**Blocked by:** 10

**Status:** done

- [x] Record check times with and without the package cache in real `bwrap` sessions for uv, Maven, Gradle and npm, and in real Docker sessions for Maven and uv. Observe the first fill and a later session's reuse. Record the check times separately from fill time and scrub project details and local paths.
- [x] Review whether the two specified Gradle folders are sufficient from the real session measurements and record the release decision. Complete the trials before proceeding with the minor release under `docs/releasing.md`.
- [x] Verify and record the manual comparisons and run the release checks in `docs/releasing.md` before the developer approves publication.

## Comments

Before approving release, compare the cold and warm Gradle results and inspect the fill's retained paths. Decide whether `.gradle/caches/modules-2` and `.gradle/wrapper/dists` are sufficient using the check times with fill time reported separately.

### Trial results, 2026-12-28

Run on Linux with the Isengard built from `main` at `8c6109c`, on throwaway sample projects: one each for uv, npm and Gradle, and a Spring Boot app for Maven. Each session was a real `isengard merge` whose base had moved, so Isengard ran the check in a real sandbox. `setup` was empty, so the check paid for every download. GitHub was a local stand-in and no agent ran.

Each time is one run, in seconds, and depends on the network. "First" is the session that also filled the cache; "later" is a new session that reused it without a refill.

| Sandbox | Tool | Check, no cache | Check, first | Check, later | Fill time | Copy size |
|---|---|---|---|---|---|---|
| `bwrap` | uv | 25.3 | 2.2 | 2.2 | 29.6 | 378 MB |
| `bwrap` | Maven | 72.7 | 9.7 | 9.5 | 72.4 | 238 MB |
| `bwrap` | Gradle | 64.1 | 11.6 | 12.0 | 61.1 | 228 MB |
| `bwrap` | npm | 6.5 | 2.7 | 3.7 | 6.9 | 20 MB |
| Docker | uv | 48.8 | 27.8 | 27.8 | 65.0 | 382 MB |
| Docker | Maven | 91.0 | 27.8 | 27.9 | 99.7 | 238 MB |

- The npm sample is small. Its download step alone, `npm ci`, went from 5.0 to 1.0.
- In Docker, `uv sync` still took 19.1 with the cache (39.7 without). The cause was not investigated.
- Unpacking the copy happens before the check, so it is not in the check times. Whole later sessions were still faster than those without the cache: 3.5 against 26.4 for uv in `bwrap`, 40.0 against 60.2 for uv in Docker, and 39.6 against 102.2 for Maven in Docker.
- The first uv sample had a failing type check, a mistake in the sample. Isengard warned that the copy might be incomplete, kept it and reused it. The times above are from after the sample was fixed.
- Changing npm's package files on the base caused one refill, which replaced the old copy.
- Ctrl-C during a Maven refill stopped it at once, kept the previous copy, and left no process or worktree behind.

**Gradle folders:** the copy held only `.gradle/caches/modules-2` and `.gradle/wrapper/dists`. With just those two, a fresh clone built with `--offline`, so nothing needed was missing. Keeping the rest of Gradle's home as well took the build from 12.1 to 7.0, because Gradle prepares some files again each time. The suggestion is that the two folders are sufficient: they remove all the downloads, and the rest is Gradle's own working state.

**Release checks:** the first run with the stricter git setup failed three tests in `package-cache-merge.test.ts`: a test helper read a bare repo from its working folder. It now uses `--git-dir`. After that, all 1778 tests passed (1 skipped), and so did `npm run check`.

**Not tried:** an `isengard run` with a real agent, macOS, and Gradle or npm in Docker.

**Release decision:** the developer accepted the two Gradle folders as sufficient and approved releasing the feature in Isengard 0.28.0.
