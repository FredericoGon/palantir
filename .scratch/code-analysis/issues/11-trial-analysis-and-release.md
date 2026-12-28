# 11: Trial analysis in GitHub and release the next minor version

**What to build:** A human runs the pre-release trial with the built engine in a throwaway GitHub repository and a scratch `ISENGARD_HOME`. In each of `bwrap` and `no-sandbox`, try one ticket, one fix and one `isengard finish` with a local script that refuses once and then passes. Use a fresh refusal for each path. The ticket and fix can use an analysis fix-up, while `finish` should refuse to create or edit the final pull request on the first invocation and publish on a later pass. Inspect the pushed commits, public dispositions and local records with a dummy credential. Record only scrubbed observations. Add a real analyzer trial to the checks waiting for a suitable computer if one is unavailable. That trial does not hold the release back.

After the scripted trial, follow `docs/releasing.md` for the next minor Isengard version and the developer's approval and npm staging steps. Existing projects need no config change. Projects enabling `analysis` must upgrade Isengard on every machine before setting it, since older versions reject the unknown key. The managed computer and lesson review changes can land independently and need no release.

**Blocked by:** 08

**Status:** ready-for-human

- [ ] In both sandbox modes, the ticket and fix trials confirm pre-push analysis, the refusal-to-pass fix-up and the disposition for the pushed commit. The `finish` trial confirms refusal leaves the final pull request untouched and a later pass publishes the disposition for origin's commit.
- [ ] Public text and local output contain no dummy value. Record scrubbed trial observations and list any deferred real analyzer trial as non-blocking.
- [ ] After the scripted trial, verify the release checks and published minor version by following `docs/releasing.md`. Include the all-machines upgrade order in the release information.
