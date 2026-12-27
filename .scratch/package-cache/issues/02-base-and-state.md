# 02: Select the base inputs and read package cache state

**What to build:** Extend the package cache core module with the pure fingerprint, file matching and state rules. Add an adapter to read the selected Git commit and the package cache state. Accept the project folder separately from the Git checkout so a watch can use its own checkout. Resolve the last fetched `origin/<base>` when `origin` exists, otherwise the local base branch. The caller supplies the project's base branch (`Feature.into` in a feature-branch project).

Read committed `setup` and `check` from the selected commit's `.isengard/config.json` and apply `.isengard/config.local.json` from the project folder. Use those same commands for the no-commands decision, the fingerprint and the fill. The session's effective `packageCache` and sandbox still come from normal config loading. Route failures reading or validating base fill inputs to the fill's warning and fallback in 03.

Fingerprint the matching paths and Git blob IDs in stable path order, the ordered `setup` and `check` lists, the sandbox name and the package cache format version. Match in every subfolder. uv uses `uv.lock`, `uv.toml`, `pyproject.toml` and `requirements*.txt`. Maven uses `pom.xml`, `.mvn/extensions.xml` and `.mvn/wrapper/maven-wrapper.properties`. Gradle uses `*.gradle`, `*.gradle.kts`, `*.versions.toml`, `gradle.properties`, `gradle.lockfile` and `gradle-wrapper.properties`. npm uses `package.json`, `package-lock.json` and `npm-shrinkwrap.json`.

Read `.isengard/package-cache/state.json` in the project folder. State records the active fill's directory, fingerprint, base commit, date, size and expected archives, plus the last failed fill's fingerprint, reason and date. Validate that directory and archive names stay within the package cache. Missing, unreadable or invalid state means no usable fill. A missing archive invalidates the active fill but a valid failed fingerprint still applies. An active fill that lists no archives is valid. Use a current fill immediately, skip a new attempt on a matching failed fingerprint, and request a fill otherwise.

**Blocked by:** 01

**Status:** done

- [x] Unit tests cover every file pattern, nested paths, list order, changed `setup`, `check` or sandbox, and an unrelated file. Reordering the same Git entries leaves the fingerprint unchanged.
- [x] An offline Git test uses the last fetched base commit when `origin` exists and the local base without `origin`. Changes to a lockfile or committed fill commands only on a ticket or feature branch leave the inputs unchanged. A local command override affects the fingerprint and the commands returned for the fill.
- [x] Tests distinguish a current fill, a matching failed fingerprint with or without a usable previous fill, and a fill that needs to run. Cover missing, unreadable and invalid state, missing archives, an empty complete fill and paths outside the package cache. Reading state does not create the package cache directory. Run `npm run check` in `engine/`.

## Comments

ADR 0027 places tracked fill inputs on the base branch. The developer's local config still overrides the committed commands.

An `origin` without a fetched base ref raises an input error for 03's warning and fallback. An unset committed config supplies no commands until the local config is applied.

Fill directory and archive names are single path components. The reader requires a real directory and regular archive files. The state fixtures are written directly because 03 implements the state writer. Its fill tests should read back the published state through this adapter.

Git path bytes are preserved in the fingerprint so renaming a matching file changes it even when the path contains non-UTF-8 bytes.
