# 04: Retain the uv, Maven and Gradle download folders

**What to build:** Extend the fill adapter and package cache core folder list from 03. Under the sandbox home keep `.cache/uv`, `.m2/repository` and `.m2/wrapper`, `.gradle/caches/modules-2` and `.gradle/wrapper/dists`, and the existing `.npm/_cacache`. Skip absent or symlinked folders and leave alternate download locations alone. Skip Gradle's `*.lock` files and `gc.properties`. In `.m2/repository` omit a version folder when its `_remote.repositories` names no repository for any artifact, so Maven's local `install` output cannot mask a later build problem. Measure the retained files across all tools against the single 2 GB limit before packing and keep one uncompressed home-relative archive per tool. Covers stories 2, 8 and 11.

**Blocked by:** 03

**Status:** ready-for-agent

- [ ] The four archives contain only the listed home-relative download locations and the allowed contents. Settings and sign-in files beside them, including `.m2/settings.xml`, `.gradle/gradle.properties` and `.npmrc`, are absent. Missing and symlinked download roots and alternate folders do not contribute files.
- [ ] Gradle locks and `gc.properties` are absent. Maven's installed-only version folders are absent, while downloaded versions and wrapper files are retained. The limit and reported size account for all retained tools together.
- [ ] Extend the fill adapter tests with setup and check scripts that populate the allowed folders and put settings and sign-in files beside them. Inspect the tar members. Use scrubbed `_remote.repositories` fixtures from real Maven output for one downloaded and one installed artifact. Keep automated tests offline. Run `npm run check` in `engine/`.
