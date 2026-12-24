# Chat fixtures

Real Sandcastle logs used by `engine/test/core-chat.test.ts` and `engine/test/chat.test.ts`, scrubbed per `docs/agents/working-on-palantir.md`:

- `one-attempt.log`: copied from `test/fixtures/questions/projects/questions-trial/.sandcastle/logs/sandcastle-services-02-sms-implementer-services-02.log`. A single-attempt run ending with `Context window: 22k`.
- `two-attempts.log`: copied from `test/fixtures/activity/logs/claude-two-attempts-implementer.log`. Two attempts in one log file (`Context window: 22k` then `Context window: 25k`).
- `two-attempts-retro.log`: copied from `test/fixtures/activity/logs/claude-two-attempts-implementer-retro.log`. The retro log for the second attempt (`Context window: 26k`).
- `no-size.log`: copied from `test/fixtures/activity/logs/claude-live-implementer.log`. A log with no `Context window:` line.
