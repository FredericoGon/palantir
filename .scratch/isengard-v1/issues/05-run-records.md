# 05: Run records

**What to build:** Every run leaves a run record inside the project's `.isengard/` folder: one versioned JSON object per line giving the project, ticket identity and path, role, provider, model, start and end time, outcome (`done`, `blocked`, `no-commits` or `failed`), tokens (input, output, cache read, cache write), branch, commit hashes and pull request link. Tokens come from Sandcastle's per-iteration usage and are recorded as unknown (`null`), not zero, when the provider doesn't report them. The records folder keeps itself out of git with its own ignore file, without touching the project's `.gitignore`.

**Blocked by:** 03

**Status:** ready-for-agent

- [ ] Each run appends exactly one record with every field above and a schema version
- [ ] A run that fails still writes a record, with outcome `failed`
- [ ] Tokens are `null` when the provider gives none, and carry Sandcastle's figures when it does
- [ ] Pull request link is `null` for runs that opened none
- [ ] After a session, `git status` in the project shows nothing from the records folder, and the project's `.gitignore` is unchanged
- [ ] Tests cover records for each outcome through the top-level run entry point
