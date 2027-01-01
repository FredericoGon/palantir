# Use Palantír from another device on a private network

**Status:** ready-for-planner

Decision record: `docs/adr/0031-the-private-network-decides-who-can-use-palantir.md`.

## Problem Statement

Palantír accepts its buttons only from the computer it runs on. A developer with a tablet on the sofa sees that a pull request is ready, taps Merge, and is refused. They have to walk to the computer. When Palantír runs on a small home server, this affects every device they use.

A private network can already bring Palantír's page to another device. There, the map, runs, tickets and pull requests load, but the activity panel, the chat list and every button are refused.

## Solution

The developer lists the addresses Palantír accepts in `palantir.config.json`, a file that stays out of Git. Any device that opens Palantír at one of those addresses can read everything and press every button that makes sense there.

Palantír still listens only on its own computer. A private network tool, such as Tailscale, passes requests to it and decides which devices get in. Palantír has no password.

With no address listed, only the computer running Palantír can use it.

## User Stories

1. As a developer on a tablet, I want to run, plan, watch, stop, retry, fix, answer and merge, so that I don't have to go to the computer.
2. As a developer on another device, I want the activity panel and the list of chats to load, so that I can see what an agent did.
3. As a developer on another device, I don't want a button that opens a window I can't see.
4. As a developer on another device, I want the command for a follow-up chat, so that I can run it on Palantír's computer over SSH.
5. As a developer, I want "Stop now" to ask first, so that a stray tap doesn't interrupt an agent.
6. As a developer who opens an address that isn't listed, I want to be told which setting to change.
7. As a developer who lists no address, I want other devices to stay refused.

## Implementation Decisions

### The setting

- `palantir.config.json` gets an optional `allowedAddresses`: a list of host names as typed in the browser, each with an optional port. For example: `["my-server.example.ts.net"]`.
- An entry has no `http://`, path or wildcard. Without a port, it matches the browser's default ports only.
- Names are compared without regard to upper or lower case, and must match exactly.
- A change takes effect without a restart, as the `terminal` setting does.
- If the setting is invalid, no extra address is accepted. The page on Palantír's own computer shows what is wrong. Nothing else stops working.

### What is checked

- Palantír keeps listening on `127.0.0.1` only. No setting changes that.
- Every request is checked, including the page itself and everything that only reads data. Today most of those aren't checked.
- The `Host` must be Palantír's local address, as today, or a listed address.
- When a request at a listed address has an `Origin`, it must be that same address, over `http` or `https`. One listed address can't act for another. The rules for local addresses stay as they are.
- Buttons still require a JSON request, so other websites can't press them.
- A refused page is a short text that names `allowedAddresses` and `palantir.config.json`. It shows no project data. Other refused requests answer 403 with a reason, as today.
- Headers added by a proxy, such as a forwarded host or a user name, are never used to let a request in.

### What works on another device

- Every action works: run, run a ticket, plan, watch, both stops, retry, fix, merge, and answering a Question. Their confirmations stay as they are.
- A request counts as coming from another device when it uses a listed address. Palantír tells the page so along with its other state.
- "Open in terminal" on a run's log is hidden, and so is the command to copy for it. The activity panel already shows the run.
- "Chat about this run" shows "Copy command", even when a terminal is configured. It says the command must be run on the computer running Palantír. The existing way to copy by hand stays for browsers that refuse to copy.
- The server also refuses to open a terminal window for a request from a listed address, so hiding the button is not the only protection.

### Stop now

- "Stop now" asks for confirmation on every device. It says that the agent working now is interrupted at once, and names "Stop after this ticket" as the gentler choice.
- "Stop after this ticket" doesn't ask, as today.

### Documentation

- The README explains the setting, with Tailscale's `serve` command as the example that was tried.
- It warns that anyone who can reach a listed address can press every button, so Palantír must never be put on the public internet, for example with Tailscale's Funnel.
- `palantir.config.example.json` stays valid without the setting.

## Testing Decisions

- Test over real HTTP with chosen `Host` and `Origin` headers, as the existing activity and chat tests do.
- With no setting: local addresses work for everything; any other address is refused for the page, the state, each read and each button.
- With a listed address: the page, each read and each action work; an unlisted address, another website's `Origin` and a different listed address as `Origin` are refused.
- Cover upper case, a port, default ports, a changed setting without a restart, and each kind of invalid entry.
- Cover that opening a terminal or a chat window is refused from a listed address, and still works locally.
- Cover the page in both cases: the terminal button, the chat's copy button with and without a configured terminal, and the "Stop now" confirmation both accepted and cancelled.
- Before release, try it on a tablet over a private network: open a run's activity, copy a chat command, start one small ticket, cancel "Stop now", and merge.

## Out of Scope

- A layout made for phones: idea #439. A phone can use the page as it is.
- A chat or a terminal inside Palantír's page: idea #440.
- A password, user accounts, or different rights for different devices.
- Listening directly on the home network.
- Installing or configuring the private network.
