# 05: Unpack a private package cache copy before setup

**What to build:** Add optional package cache inputs to `buildSandbox` and `buildSandboxWithoutAgent` in `engine/src/agents.ts`. For `bwrap`, mount only the active fill directory read-only at its host path. In `adapters/ready-sandbox.ts`, unpack each mounted archive under the sandbox's private home before project `setup`. Require a supported provider and a mounted fill. If an archive cannot be unpacked, remove that tool's partial download folders, keep the others and warn once per session. Let a sandbox start cold if the developer deletes the selected directory before the mount. Give callers a way to share the warning scope across sandboxes. Command wiring follows in 06–09.

**Blocked by:** 04

**Status:** done

- [x] Both `bwrap` factories mount only the active directory read-only and preserve their existing mounts. An unsupported provider and a sandbox that receives no mount skip unpacking, including when a host sandbox gets a cache input.
- [x] Tests through sandbox startup show the copy is present before `setup`. A broken archive removes only that tool's partial contents and produces one warning across sandboxes in the same session. Deletion between selection and startup permits a cold sandbox. In both cases `setup` still runs.
- [x] A real `bwrap` test where installed shows that a sandbox command cannot write the mounted archives, that the package cache directory above the mounted fill is inaccessible through the mount, and that changes to a private copy are absent from the next sandbox. Use the existing test scratch location outside `/tmp` and `/home/agent` described in `docs/agents/lessons.md`. Run `npm run check` in `engine/`.

## Comments

The factories attach the active fill to the provider when they configure its mount. A session can pass the same `packageCacheWarningScope` to each sandbox startup. Sandcastle requires user mounts to exist, so startup retries cold if Bubblewrap reports that the selected source disappeared before running the shell.

The real Bubblewrap tests passed, including extraction of real tar archives, a truncated archive that leaves partial files, and cold startup after deletion. The engine check and root test suite both passed.

Startup reads unpack warnings from the output before setup begins and retains the full error output so a noisy failure still names the setup command.
