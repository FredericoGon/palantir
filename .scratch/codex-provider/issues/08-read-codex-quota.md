# 08: Read and display live and saved Codex quota

**What to build:** Add a Codex branch to `readQuotas` in `engine/src/quota.ts` for the terminal question and `isengard quota [--json]`. While holding Codex and after the shared sign-in preparation, start `codex app-server` against the isolated home. Speak JSON over standard input and output in the spec's order: `initialize`, `initialized`, `account/rateLimits/read`. Stop it at the reply or after 10 seconds. Parse the trial's real reply (`rate-limits.json`) and session `rate_limits` (`session.jsonl`), in `engine/test/fixtures/codex/`; their field names differ. Leave `OPENAI_API_KEY` and `CODEX_API_KEY` out of the app-server's environment. Label the 300- and 10080-minute limits “5-hour” and “7-day”, and show the percentage remaining and reset time.

Persist live readings and the last session-file `rate_limits` after each role in `<Isengard's home>/quota/codex.json`, with their time, before the next cleanup removes the source. When another process holds Codex, show the saved figures with their read time, without starting the app-server or changing the sign-in. Treat saved figures past reset and unusable replies as unknown. A ticket that finds an active quota reading can wait for it to finish within the reading's 10-second bound. Other ticket holds still cause immediate refusal or skip. The owning process can read live between roles when its agent has stopped. Covers stories 11, 12 and the live quota inputs for story 25.

**Blocked by:** 06

**Status:** done

- [x] Live quota follows the verified protocol and stops at reply, failure or timeout, releasing its hold
- [x] The terminal question and quota command can show both percentages and reset times. JSON provides the last read time for saved figures
- [x] Both live replies and session readings update the saved figures. Busy readers use the cache without touching the sign-in, and expired, unavailable or unreadable values appear as unknown
- [x] A ticket can proceed when a short quota reading ends. An owner between roles can read without taking a second hold, and a competing reader cannot start while that agent is running
- [x] Use the real trial fixtures in quota parsing and recording tests, `engine/test/quota-commands.test.ts` for CLI output, and a two-project contention test with a stand-in app-server for the handshake, timeout and cache paths

## Comments

- The cache keeps the newest usable reading. A failed live request displays unknown. A later busy reader can still show the last usable figures until their limits reset.
- The terminal question was checked in a terminal with the trial reply. The installed Codex CLI acknowledged the handshake and returned an account error in an unsigned scratch home. The signed-in reply and session were verified using the trial's captured output.
