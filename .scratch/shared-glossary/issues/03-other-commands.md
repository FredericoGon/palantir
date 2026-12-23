# 03: The other commands use the shared glossary

**What to build:** what ticket 01 does for `run` also holds for `plan`, `merge`, `fix`, `answer` and `watch`. See parts 1 to 4 of `.scratch/shared-glossary/spec.md`.

- **Sandbox and prompt:** the planner, the merger and the fixer get the read-only mount and the prompt lines, and so does a run that continues after an answer.
- **A missing file,** checked where each command checks Docker today, and before that check:
  - `plan`, `merge` and `fix` stop, with no failed ticket and no run record;
  - `answer` records the answer, then says why nothing started;
  - `watch` keeps running, starts nothing, prints the message and tries again at its next check. The tickets don't count as attempted.
- **A file Docker can't see** (part 2 of the spec): with the `docker` sandbox, for `run` as well as the commands above, and right after the Docker checks, check that the glossary arrives in a container as a file. If not, react as for a missing file. Where Docker runs in a virtual machine that shares only some folders, `-v` otherwise puts an empty folder in the file's place without an error, and the agents work without the glossary.
- **Watch:** a relative path starts at the project folder, not at the watch's own checkout in `.isengard/base/`.
- **Docs:** `engine/README.md`, where it describes these commands.

Covers stories 1, 3, 4, 5 and 8 for the other commands.

**Blocked by:** 01

**Status:** done

- [x] The planner's, the merger's and the fixer's prompts hold the lines, and so does the prompt after an answer; without the setting, all are unchanged
- [x] The merger's and the fixer's sandboxes get the mount
- [x] With the file missing, `plan`, `merge` and `fix` stop before any agent starts and write no run record
- [x] With the file missing, `answer` keeps the answer and says why nothing started
- [x] A watch starts the ticket at the next check once the file is there, and a relative path leads to the same file as for `run`
- [x] With `docker` and a file the container can't see, `run`, `plan`, `merge`, `fix`, `answer` and `watch` react as for a missing file, and the message says to share the file's folder with Docker or move the file; other sandboxes and projects without the setting start no extra container
- [x] A merge that needs no agent works without the file
- [x] `engine/README.md` is updated; the tests and `npm run check` in `engine/` pass

## Comments

- The Docker container visibility check runs `docker run --rm --entrypoint sh --mount type=bind,source=<real>,target=/home/agent/shared-glossary.md,readonly <image> -c 'test -f /home/agent/shared-glossary.md'`. Overriding `--entrypoint sh` is required because Sandcastle's Dockerfile uses `ENTRYPOINT ["sleep", "infinity"]`. A failure throws `GlossaryNotReadyError` (matching a missing file's reaction across all six commands); a timeout throws `DockerNotReadyError` (matching `docker image inspect`).
- For runs that continue after an answered Question (`run`, `plan`, `merge`, `fix`), resumed sessions append the glossary context to the answer prompt via `withGlossaryContext`, while fresh fallback sessions keep it once inside `buildPrompt`'s `# Context`. Without `glossary`, every prompt stays identical word for word.
- Merger and fixer sandbox mounts are verified both cross-platform (spying on `buildSandbox`) and in real `bwrap` sandboxes (`engine/test/glossary-sandbox.test.ts`).
