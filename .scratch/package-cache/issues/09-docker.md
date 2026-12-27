# 09: Use the package cache in Docker sandboxes

**What to build:** Enable Docker in the package cache session paths from 06–08. Keep the same base selection, state, fingerprint, fill, stop and failure rules, and the same check order. Use the existing Docker readiness checks before filling, including the no-agent Docker check where the merge already requires it. Use the same no-agent fill adapter and fresh sandbox as for `bwrap`. In `engine/src/agents.ts` have `buildSandbox` and `buildSandboxWithoutAgent` mount only the active fill directory read-only at `/home/agent/.isengard-package-cache`. In `adapters/ready-sandbox.ts`, unpack from that path into the private home ahead of `setup`. Handle Docker startup, deletion of the active folder and unpack errors with the same fallback as `bwrap`, including when the image lacks `tar`. Keep the package cache under the project folder so Docker on macOS can read it. Covers story 9 and the Docker side of stories 1–8 and 11–12.

**Blocked by:** 07, 08

**Status:** ready-for-agent

- [ ] Docker agent and no-agent factories receive the active fill directory as a read-only mount at the specified path. No other package cache directories are mounted, and the fill sandbox receives no old archives.
- [ ] Docker readiness refusal prevents a fill. A Docker session fills and reuses between sessions, unpacks ahead of `setup`, and continues on fill or unpack failure. Deleting the selected directory before sandbox startup permits a cold sandbox. The sandbox's own changes do not carry into the next copy. A change of sandbox invalidates the current fingerprint.
- [ ] Exercise the Docker factory options and command path using the fake Docker readiness and sandbox seams in `engine/test/docker-ready.test.ts` and `engine/test/glossary-docker.test.ts`. Check the unpack ordering and failure with a Docker-named test sandbox, without requiring Docker or network access for the automated suite. Run `npm run check` in `engine/`.
