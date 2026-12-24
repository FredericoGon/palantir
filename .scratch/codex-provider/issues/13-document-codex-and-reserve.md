# 13: Document Codex setup and reserve providers

**What to build:** Update `engine/README.md` with `isengard login codex`, `isengard login codex --remove`, the Codex provider entry, per-role defaults and overrides, the `bwrap` requirement and the cross-project one-run-at-a-time rule. Explain the busy message and how to end the sign-in from the ChatGPT account. Describe ADR 0022's risk: a Codex agent can read or damage the isolated sign-in, and OpenAI recommends API keys for automation. Explain the `reserve` setting and its effect on suggestions, manual choice and primary provider use. Remind developers to upgrade every machine that uses the project before committing `reserve`, since older Isengard rejects it.

**Blocked by:** 11

**Status:** ready-for-agent
**Size:** small

- [ ] The README includes a valid Codex provider example, sign-in and removal, sandbox and hold rules, and the ADR 0022 risk and revocation guidance
- [ ] The README includes a valid reserve example and explains suggestions, primary provider behaviour and upgrade order
- [ ] Check the examples against the configuration and CLI tests, format `engine/README.md` with Prettier in write mode and run `npm run check` in `engine/`
