# 02: Correct token totals in Isengard

**What to build:** A Claude Code run's record carries the tokens for the whole run, not just the last assistant message's usage, which is what Sandcastle reports. Isengard wraps the Claude Code provider and takes the totals (input, output, cache read, cache write) from the final result line Claude Code prints at the end of its output. When that line is missing, the tokens are unknown (`null`). Other providers keep Sandcastle's figures. See the spec's implementation decision on token totals.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] A run whose agent output ends with a result line records that line's totals
- [ ] A run whose output has no result line records unknown tokens, not zero
- [ ] A run of a provider Isengard doesn't wrap still records Sandcastle's figures
- [ ] Tested through the top-level run entry point with a fake agent that prints Claude Code-style output
