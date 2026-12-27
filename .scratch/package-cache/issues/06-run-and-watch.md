# 06: Give run and watch sandboxes a private package cache copy

**What to build:** Connect the fill to `run` in `engine/src/session.ts` for `bwrap`, including the ordinary sessions started in `engine/src/watch.ts`. Use the original `options.cwd` for `.isengard/package-cache/`, even when `checkout` is `.isengard/base/`, and use `Feature.into` for the package cache's base in feature-branch projects. Ask for the fill only when taking a ticket. Keep the claim held, check provider, quota, shared glossary and sandbox readiness, start live status and install Ctrl-C handling before filling. In `runClaimed`, the first eligible ticket must already have passed the per-ticket hold and quota checks, but the fill must precede starting that ticket, its branch, its records and the watch's started counter. A dry run, an empty or capped queue, a refused session or a follow-up chat does not use a package cache. Leave answered merge/fix continuations to their own entry points, since they can take a different route to their first sandbox.

Carry the selected fill and a warning scope through the session into `runTicket`, using the startup path from 05. The pipeline and its check use the same sandbox copy.

Make the first Ctrl-C abort a fill in progress, including when a watch owns the signal. Preserve the existing first Ctrl-C behavior once a ticket is at work. Stop before taking the ticket, await cleanup and release the session resources. If a fill fails, continue to the ticket with the previous fill or without one. For unsupported sandboxes or no commands, use the eligibility result and say why once in the session. A missing or false setting gives no new log line or package cache folder. Fill and unpack diagnostics go only to logs, with no change to the format of live status, records, `isengard tickets --json`, role files or prompts. Time the ticket starting after the fill. Covers stories 1–8 and 10–12. Ticket 09 adds Docker.

**Blocked by:** 05

**Status:** done

- [x] An eligible run fills before its first ticket. Its `setup`, fake agent and check see the copy. A second session reuses the fill, a changed lockfile on the base ref refills, and a ticket or feature branch lockfile change alone does not. A watch gets the same behavior and writes the package cache in the project folder.
- [x] An unsupported sandbox and a project without `setup` or `check` each log one applicable line. Unset or false produces no package cache log or directory. Dry run, follow-up chat, no ticket taken and refusals produce no fill. A host sandbox never unpacks into the developer's home.
- [x] An unsuccessful fill warns and lets the ticket finish with the previous fill if usable, or with a cold sandbox. The next session skips the failed fingerprint and retries after the folder is deleted. Broken unpack warns and lets the ticket finish.
- [x] SIGINT during `setup` or `check` of the fill stops on the first press, leaving no temporary branch, worktree or fill directory, no ticket record and no recorded failure. The watch does not count a ticket as started and a later session retries the fill.
- [x] Use offline command tests with a throwaway Git repo, fake agents and publisher, and a sandbox test double with a private home. Run `npm run check` in `engine/`.

## Comments

The run loop currently does part of its preflight per ticket. Place the fill after the first ticket that gets past those checks, before incrementing its counters. Keep fill logic out of `runTicket`'s baselined role loop. The watch's graceful-stop flag and force-stop signal differ today, so the fill needs to see the first press without changing how an active ticket stops.

The fill uses the project folder for Git and storage, so a watch can use the fetched base ref and the project's `copyToWorktree` inputs. The watch passes its wake signal to cancel the fill on the first Ctrl-C. The session keeps control of SIGINT during sandbox startup, when Sandcastle can install its shutdown handler.

The engine check and the repository-level `npm test` both passed. The command tests use real Git and tar output in temporary projects, with a private home for each sandbox.

The review exercised run and watch with real Bubblewrap and a local npm tarball. The first SIGINT during fill setup cleaned up the temporary worktree and branch. A later session filled the package cache, and the next session reused it. A command test also checks that a busy Codex hold prevents the fill and that an interrupted fill releases the ticket's hold.
