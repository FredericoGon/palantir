# 08: Docker checks in `answer` and `watch`

**What to build:** the Docker checks from ticket 07 also run before `isengard answer` resumes an agent and before a watch starts a ticket, with the behaviour each command needs. See part 5 of `.scratch/first-trial-fixes/spec.md`.

- **`answer`** (`engine/src/answer.ts`) still records the answer: the commit on the branch and the answer record. Then, when Docker is not ready, it says why nothing started, as it does today when the wrong branch is checked out (`checkResumable` returns a `hold` message that starts "The answer is recorded but nothing was started"). Nothing resumes.
- **`watch`** (`engine/src/watch.ts`) keeps running when Docker is not ready: it starts nothing, prints the message and tries again at its next check. The tickets don't count as attempted: no ticket or run record, nothing added to the day's count of started tickets, and no ticket left in a state the watch would not retry. Once Docker is ready, the next check starts the ticket.
- The same rules as ticket 07 apply: only with `"sandbox": "docker"`, only when an agent is about to start, a 10-second timeout per Docker command, never a token value in a message.
- **Docs:** `engine/README.md` and `docs/agents/docker-sandbox.md` say how `answer` and `watch` behave when Docker isn't ready.

Covers story 6 (for `answer` and `watch`).

**Blocked by:** 07

**Status:** done

- [x] With Docker not ready, `answer` commits the answer and writes its record, starts no agent, and prints why nothing started
- [x] With Docker not ready, a watch check prints the message, starts no agent and writes no ticket or run record, and the watch goes on to its next check
- [x] The day's count of tickets the watch started does not grow while Docker is not ready
- [x] A watch whose next check finds Docker ready starts the ticket
- [x] A project with another sandbox runs no Docker command in `answer` or `watch`
- [x] `engine/README.md` and `docs/agents/docker-sandbox.md` describe the behaviour
- [x] Tests cover each case above through `answer` and `watch` with a fake Docker runner whose answer changes between checks, fake agents and a scratch `ISENGARD_HOME`; `npm run check` in `engine/` passes

## Comments

- Read `docs/agents/lessons.md` first, especially the entries on `run.test.ts` and `watch` tests.
- A watch calls `run()` with `startedBy: "watch"` once per check; today an error thrown from `run()` is caught in `check()` and printed as "The check failed". Make sure the Docker refusal reaches the log as its own message, and that it happens before anything counts the ticket as started.
- `answer` passes a resume on to `run`, `plan`, `merge` or `fix`; the Docker check belongs in `checkResumable` (or next to it) so that the answer is recorded first and no resumed command is called.
- Decision: `checkDocker` now throws a `DockerNotReadyError` (in `engine/src/adapters/docker-ready.ts`). A watch's `check()` catches it and logs "Docker is not ready, nothing started until the next check: …" instead of "The check failed". `run()` checks Docker before anything starts a ticket or adds to the day's count, so the watch had nothing else to change.
- Decision: `answer` checks Docker as the last step of `checkResumable` (in `dockerResumable`), after the branch and quota checks, for the provider the resume would use. The hold message is "The answer is recorded but nothing was started: <message>". It doesn't add "run `isengard run`", because every Docker message already ends with "Then run Isengard again". When Docker is ready, the resumed command checks Docker once more (two or three more quick `docker` commands).
- To check by hand before the release, as the spec says: `answer` and `watch` with Docker stopped. The tests use a fake Docker runner only.
