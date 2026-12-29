# 11: Trial analysis in GitHub before the minor release

**What to build:** A human runs the pre-release trial with the built engine in a throwaway GitHub repository and a scratch `ISENGARD_HOME`. In each of `bwrap` and `no-sandbox`, try one ticket, one fix and one `isengard finish` with a local script that refuses once and then passes. Use a fresh refusal for each path. The ticket and fix can use an analysis fix-up, while `finish` should refuse to create or edit the final pull request on the first invocation and publish on a later pass. Inspect the pushed commits, public dispositions and local records with a dummy credential. Record only scrubbed observations. Add a real analyzer trial to the checks waiting for a suitable computer if one is unavailable. That trial does not hold the release back.

Commit the scrubbed trial results in this ticket. Existing projects need no config change. Projects enabling `analysis` must upgrade Isengard on every machine before setting it, since older versions reject the unknown key. The managed computer and lesson review changes can land independently and need no release.

**Blocked by:** 08

**Status:** done

- [x] In both sandbox modes, the ticket and fix trials confirm pre-push analysis, the refusal-to-pass fix-up and the disposition for the pushed commit. The `finish` trial confirms refusal leaves the final pull request untouched and a later pass publishes the disposition for origin's commit.
- [x] Public text and local output contain no dummy value. Record scrubbed trial observations and list any deferred real analyzer trial as non-blocking.

## Comments

The human checks the pushed revision and public disposition against the local trial record for each path in both sandbox modes. Once the trial and feature have landed on `main`, propose the minor release under `docs/releasing.md` and include the all-machines upgrade order in the release notes. The developer's approval and npm staging are release steps after merge.

### Trial results, 2026-12-29

Run on Linux with the Isengard built from `main` at `2d52cdf`, in a private throwaway GitHub repo with a scratch `ISENGARD_HOME`. The analyzer was a local script. It printed a dummy credential on both stdout and stderr on every run, and refused until the code met its rules. The project's `check` also failed if it could see the credential.

| Sandbox | Step | First analysis | What followed | Disposition on GitHub |
|---|---|---|---|---|
| `bwrap` | Ticket (Codex) | Refused | Fix-up by the reviewer, then passed | Passed after a fix-up |
| `bwrap` | Fix (Codex) | Refused | Fix-up by the fixer, then passed | Passed after a fix-up |
| `bwrap` | `finish` | Refused, exit code 1, no pull request opened | Passed after a new commit, pull request opened | Passed |
| `no-sandbox` | Ticket (Claude Code) | Refused | Fix-up by the reviewer, then passed | Passed after a fix-up |
| `no-sandbox` | Fix (Claude Code) | Refused | Fix-up by the fixer, then passed | Passed after a fix-up |
| `no-sandbox` | `finish` | Refused, exit code 1, no pull request opened | Passed after a new commit, pull request opened | Passed |

- **Nothing left early:** GitHub was watched every few seconds during the tickets and fixes. The branch and its pull request appeared or moved only after an analysis had passed.
- **Right commit:** each disposition named the pushed commit, and the local records named the same one.
- **An existing final pull request:** in `no-sandbox`, `finish` was also refused while the final pull request was open. Its description stayed as it was, and the next pass updated it.
- **No leak:** a search after the runs found the dummy credential in no log, run record, live status, agent log, commit, pull request or comment. Local output showed `***` in its place. The check didn't see the credential in either mode.
- **Findings in commit messages:** the analyzer's raw output wasn't published. One agent named the rule it had fixed in its own commit message, which is public with the branch.
- **Sandbox and provider:** Codex requires `bwrap`, so the `no-sandbox` ticket and fix ran on Claude Code.
- **An extra fix:** the first `bwrap` fix passed its analysis at once, so it was repeated with a rule the agent couldn't read in advance. The table shows the repeat.
- **Small wording problem, not from this feature:** in `no-sandbox`, the pull request still says the check commands "ran in Isengard's sandbox".

**Deferred, and not blocking the release:** a trial with a real analyzer, on a computer that has one.
