# 07: Full project config

**What to build:** A project's committed Isengard config can set everything v1 allows, and mistakes are caught before anything runs. Beyond the base branch and pipeline: any of a role's agent settings (provider, model, effort, tools, MCP servers), merged over the role's defaults; the sandbox, chosen from the ones Sandcastle offers; the commands that prepare the sandbox and the files copied into it; and the branch name pattern. A project can never replace a role's instructions (ADR 0002). No secrets go in the config; agent credentials still come from Sandcastle's own environment handling.

**Blocked by:** 06

**Status:** ready-for-agent

- [ ] A project can change a role's provider, model, effort, tools and MCP servers, and the run uses them
- [ ] Settings a project doesn't change keep the role's defaults
- [ ] There is no config setting that changes a role's instructions
- [ ] A pipeline naming an unknown role is rejected before anything runs, listing the available roles
- [ ] Unknown keys and wrong types are rejected before anything runs, with a message naming the problem
- [ ] The sandbox, setup commands, files to copy and branch pattern can be set, and are used
- [ ] Tests cover each setting and each kind of config error through the top-level run entry point
