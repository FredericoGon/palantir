# 05: Try private-network access on a tablet

**What to build:** Before shipping, a human tries the combined feature on a tablet over a private network. Use Tailscale Serve on the computer running Palantír and list the host name the tablet opens in its browser in that computer's gitignored `palantir.config.json`, with a port if the browser address uses a non-default port. Use a project with an agreed small ticket and a pull request the human can review and merge. In order, open a run's activity, copy a follow-up chat command, start one small ticket, cancel **Stop now**, and review and merge the pull request through Palantír. Add the working `tailscale serve` invocation to the private-network instructions in the `Config` section of `README.md`, replacing any real host names or other private details with examples.

**Blocked by:** 03, 04

**Status:** ready-for-human
**Size:** small (~10 lines)

- [ ] On the tablet, open a run's activity and see what the agent did.
- [ ] Copy the follow-up chat command and see the instruction to run it on the computer running Palantír.
- [ ] Start one small ticket and observe it running. Tap **Stop now**, cancel the confirmation and observe the run continue.
- [ ] Review and merge the agreed pull request from the tablet and verify the resulting merge.
- [ ] Record the trial result under this ticket's `## Comments` and verify the README example matches the command that actually worked, with private details replaced. Follow the Palantír-only row in the `When to release` table in `docs/releasing.md`.

## Comments

For the tablet trial, first check locally that the finished run has an enabled **Chat about this run** button. Choose a small ticket that leaves enough time to cancel the prompt while an agent is working, and use an Isengard ticket pull request the human has reviewed and is ready to merge.
