# 01: Every run ends with a retro, recorded in version 3 records

**What to build:** When a run's work ends, before the next role starts or the sandbox closes, Isengard resumes that run's agent session with the shared retro prompt (spec, "The retro prompt"). It reads the retro through Sandcastle's structured output: a `<retro>` tag holding `findings` and `failedCommands`, checked against a schema, retried once. The retro happens whether the run committed, committed nothing or threw (resuming through the session id on Sandcastle's error). Run records move to schema version 3 and gain a `retro` object: `outcome` (`done`, `skipped` or `failed`), an optional `reason`, `tokens` counted like the run's, `commits`, and each finding's `kind` and `summary`. The retro's commits are recorded apart from the run's, and only the run's own commits decide whether the next role runs, whether the branch is kept and whether a pull request opens. A retro that fails never changes the run's or the ticket's outcome. A provider that cannot resume, or `"retro": false` in `.isengard/config.json`, records the retro as `skipped` with its reason. This ticket only records findings; where they go is ticket 02.

**Blocked by:** none

**Status:** ready-for-agent

- [ ] Every run, including one that threw, is followed by a retro in the same agent session, before the next role starts
- [ ] The retro prompt is one text in the roles module, shared by every role and not part of any role's description
- [ ] Run records are version 3 and carry the retro's outcome, tokens, commits and finding summaries; ticket records are unchanged apart from the version
- [ ] Invalid retro output is retried once, then recorded `failed`, with the run's and ticket's outcomes unchanged
- [ ] Retro commits alone never make the next role run, keep a branch or open a pull request
- [ ] A provider without session resume, and `"retro": false`, record `skipped` with a reason; `"retro"` must be a boolean
- [ ] The engine README describes the retro, the `retro` setting and the version 3 record
- [ ] Tested through the top-level `run()` with a fake agent that supports resume; the fake agent's stream lines and retro output are copied from real Claude Code output
