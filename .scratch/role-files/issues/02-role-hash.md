# 02: Run records carry the hash of the role text a run used

**What to build:** Every run record gains `roleHash`: the first 12 hex characters of the SHA-256 of the role's assembled text (includes replaced), taken before the run's own ticket and spec details are appended (spec, "Role hash"). Run records move to schema version 6. Retro runs keep no hash of their own. Versions 1 to 5 stay valid to read.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] Run records are version 6 with a `roleHash`
- [ ] The hash changes when a role file or a file it includes changes, and stays the same otherwise
- [ ] Versions 1 to 5 still read
- [ ] The engine README describes `roleHash` and version 6
- [ ] Tested through `run()` with a fake agent and a temporary roles folder
