# 04: Explain private-network access in the README

**What to build:** In the `Config` section of `README.md`, document the optional `allowedAddresses` in the gitignored `palantir.config.json`. Show a fictional browser host name such as `my-server.example.ts.net` and explain the optional port, the browser-default port behavior for names with no port, exact case-insensitive matching, reload without restart and local-only access with no list. Explain that Palantír listens on its own computer at `127.0.0.1` and that the private network tool passes requests to it and controls access. Name `tailscale serve` as the private-network example. Ticket 05 adds the exact version of the command used in the tablet trial.

Warn that anyone who can reach a listed address can read project data and press every action button available there. Palantír has no password and must never be exposed to the public internet, including through Tailscale Funnel. Update `Opening a command in your terminal` to describe the remote activity and follow-up chat behavior, including running the copied command on Palantír's computer. Keep `palantir.config.example.json` valid with the setting omitted.

**Blocked by:** 02

**Status:** done
**Size:** small (~30 lines)

- [x] The README identifies the setting, syntax, live reload, local-only default, private-network access model and public-internet warning. Examples contain fictional data, and the example config is still valid with no listed addresses.
- [x] An unlisted address's refusal points to the documented setting. The README explains that an invalid list leaves access local and shows an error on the local page. The activity panel and follow-up chat instructions agree with 02, including the remote copy path with a configured terminal. Run the project's check (`npm test` at the root and `npm run check` in `engine/`).

## Comments

The repo has no recorded Serve invocation for this feature. The tablet trial supplies the exercised example so the README can describe what was actually tried.

The README links to the `tailscale serve` reference. Running `tailscale serve` on a private network is part of ticket 05. A throwaway Palantír server loaded the README's fictional addresses and the example config through the normal config reader. The trial verified case-insensitive matching, default and explicit ports, reload, refusal text, and the local error for an invalid list. All 33 focused access, chat, and terminal tests passed, as did `npm run check` in `engine/` and all 345 root tests.
