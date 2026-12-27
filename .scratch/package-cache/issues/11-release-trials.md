# 11: Measure real package cache sessions before release

**What to build:** Have a human compare actual check times with and without the package cache in real sessions for uv, Maven, Gradle and npm, and repeat for Maven and uv in Docker. Use the built Isengard and `docs/agents/docker-sandbox.md` for Docker. Inspect the Gradle result specifically with `.gradle/caches/modules-2` and `.gradle/wrapper/dists`, because the earlier measurements used a different folder list. Record scrubbed results and a human decision on whether those folders are sufficient before releasing the feature. Use `docs/releasing.md` for the minor Isengard release and its approval. Existing projects can leave their config as it is. Any project opting in upgrades every machine before adding the key. Docker images from the template need no rebuild. Covers the manual checks for stories 1, 8, 9 and 11.

**Blocked by:** 10

**Status:** ready-for-human

- [ ] Record check times with and without the package cache in real `bwrap` sessions for uv, Maven, Gradle and npm, and in real Docker sessions for Maven and uv. Observe the first fill and a later session's reuse. Record the check times separately from fill time and scrub project details and local paths.
- [ ] Review whether the two specified Gradle folders are sufficient from the real session measurements and record the release decision. Complete the trials before proceeding with the minor release under `docs/releasing.md`.
- [ ] Verify and record the manual comparisons and run the release checks in `docs/releasing.md` before the developer approves publication.

## Comments

Before approving release, compare the cold and warm Gradle results and inspect the fill's retained paths. Decide whether `.gradle/caches/modules-2` and `.gradle/wrapper/dists` are sufficient using the check times with fill time reported separately.
