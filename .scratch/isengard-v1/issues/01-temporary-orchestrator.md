# 01: Temporary orchestrator in palantir

**What to build:** Sandcastle can run agents on palantir's own tickets, so that the rest of Isengard v1 can be built ticket by ticket under Flow 2. This is a temporary copy of an existing project's orchestrator script, adjusted for palantir (palantir has no dependencies to install today; the Isengard package will bring its own). It is deleted again in ticket 09, when palantir switches to Isengard. Needs a human: agents can't build the tool they run on.

**Blocked by:** None (can start immediately)

**Status:** ready-for-human

- [ ] Sandcastle is installed in palantir as a dev dependency, with its credentials in a gitignored env file and a committed example
- [ ] A dry run lists ticket 02 as the only ready ticket
- [ ] The script's prompt contains nothing specific to the project it was copied from (no npm-only commands that palantir can't run, no paths from that project)
- [ ] The script is committed, marked in a comment as temporary until ticket 09
