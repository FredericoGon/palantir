# 01: Palantír `/state` tests

**What to build:** Palantír gets automated tests, so the later tickets can change it safely. The tests use Node's built-in test runner, so Palantír keeps no dependencies. Each test starts the server on a spare port with its projects folder pointing at a temporary folder of hand-made Sandcastle logs, then checks the JSON `/state` returns. This ticket covers today's behaviour only, and changes nothing a user sees.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] A test command runs Palantír's tests with no dependencies installed
- [ ] Tests cover runs that are running, done, failed and stalled, judged from the log's end markers and how recently it changed
- [ ] Tests cover a run's role taken from its name, and a project's place taken from the config
- [ ] A project with no Sandcastle logs is left out, as today
- [ ] The server can be started on any port and projects folder without changing what `npm start` does
