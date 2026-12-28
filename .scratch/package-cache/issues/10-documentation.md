# 10: Explain how to opt in and retry a package cache fill

**What to build:** In `engine/README.md` document `"packageCache": true` in `.isengard/config.json`, the optional boolean default, and the local override. Cover `bwrap` and Docker, the ignored setting in other sandboxes, the no-commands case, the base branch and fingerprint triggers, and the delay on first or changed fill. List the exact home-relative folders kept for uv, Maven, Gradle and npm, the Gradle lock and Maven installed-artifact exclusions, and the 2 GB limit. Explain private copies before `setup`, the project's `.isengard/package-cache/`, what a failure does, when it retries and how to delete the folder to retry sooner. Link to it from the Maven and Gradle downloads section. In `docs/agents/docker-sandbox.md` say that the image needs `tar` and the template's base image has it. State the upgrade order. The feature ships in a minor Isengard release, opt-in projects need the new version everywhere before adding the key because older Isengard versions reject it, and images built from the template need no rebuild. Covers the developer guidance for stories 1–5, 7–10 and 12.

**Blocked by:** 09

**Status:** done

**Size:** small

- [x] `engine/README.md` covers the setting, support, retention, fill timing, limit, project folder, failure and retry. The Maven and Gradle downloads section links to it and agrees with it.
- [x] `docs/agents/docker-sandbox.md` covers `tar` and the template, and the upgrade instructions put upgrading every machine before enabling the key.
- [x] Compare both docs with the implemented behavior and `docs/sandbox/Dockerfile.template`, check the new link, format `engine/README.md` with the engine's Prettier, and run `npm run check` in `engine/`.

## Comments

The engine README puts the package cache under Config and links to it from the Maven and Gradle downloads section. The Docker guide links to the same section and includes the upgrade order so it can be followed on its own. Verified the links and compared both docs with the cache implementation and Dockerfile template. The engine check and root tests passed.

Review clarified where to put commands for a base-branch fill and that repeated attempts are skipped when the failure was recorded for the same fingerprint.
