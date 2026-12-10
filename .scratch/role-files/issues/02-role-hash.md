# 02: Run records carry the hash of the role text a run used

**What to build:** Every run record gains `roleHash`: the first 12 hex characters of the SHA-256 of the role's assembled text (includes replaced), taken before the run's own ticket and spec details are appended (spec, "Role hash"). Run records move to schema version 6. Retro runs keep no hash of their own. Versions 1 to 5 stay valid to read.

**Blocked by:** 01

**Status:** done

- [x] Run records are version 6 with a `roleHash`
- [x] The hash changes when a role file or a file it includes changes, and stays the same otherwise
- [x] Versions 1 to 5 still read
- [x] The engine README describes `roleHash` and version 6
- [x] Tested through `run()` with a fake agent and a temporary roles folder

## Comments

- `run()` gained a `rolesDir` option (for tests); the hash is `hashRoleText` in `engine/src/roles.ts`, taken over the loaded role's `text`.
- Readers of `runs.jsonl` never check `schemaVersion`, so versions 1 to 5 read as before; existing tests that write older records still pass. The engine bumps every record kind to version 6, not only run records.
- The "did not start" run record also carries the first pipeline role's hash.
- No real agent run was done here; the fake agent covers the record shape.
