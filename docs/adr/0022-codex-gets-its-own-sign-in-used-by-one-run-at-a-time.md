# Codex gets its own sign-in, which the sandbox can renew and one run uses at a time

Codex, OpenAI's coding tool, becomes a provider a developer can choose for a ticket, paid for by their ChatGPT plan. ADR 0012 still holds: the whole ticket stays on the provider chosen for it, and one developer has one sign-in per provider.

Codex renews its sign-in while it works and saves the new one. OpenAI warns that a sign-in shared by jobs running at the same time can stop working. So:

- **Isengard has a Codex sign-in of its own**, kept in Isengard's home and separate from the one the developer uses.
- **The sandbox can write to that sign-in**, unlike Antigravity's read-only token, so that a renewal during a run is kept. Sandboxes of other providers never get it.
- **One Codex run at a time uses it**, across all of the developer's projects.
- **Codex runs only in the `bwrap` sandbox**, like Antigravity.

While a ticket holds Codex, a ticket in another project that needs it is refused or skipped at once, naming the project that has it; nothing waits. The hold lasts until the ticket's work ends, so it isn't lost between two roles. Reading what is left also uses the sign-in, so during a run Isengard shows the last figures it knows, with their time, instead of asking for new ones.

A trial on 2026-12-24 tested this in a real sandbox before anything else was built. A renewal asked for inside the sandbox was saved, and later runs, a quota reading and the developer's own Codex still worked. A renewal that Codex starts by itself during a run has not been seen yet; if one is lost, this decision is reopened.

## Considered options

- **A read-only sign-in, as for Antigravity**: rejected because a renewal could not be saved, so a later run would probably find the sign-in no longer valid.
- **The developer's own Codex sign-in**: rejected because their own Codex and an agent could renew it at the same time, and its folder also holds their settings and past conversations.
- **An API key**: what OpenAI recommends for automation, but rejected because it is paid for separately, and the point is to use the plan's limits.
- **A reviewer on another provider than the implementer**: left as a separate idea. A second opinion from another model looks useful, but it changes how a ticket is chosen, paused and resumed.
- **Private projects only**: OpenAI says not to use a ChatGPT sign-in in CI for public repositories. We read that as being about outsiders setting off a job that exposes the sign-in. Isengard has no such trigger: it runs on the developer's own computer, on tickets they accepted. So public projects may use Codex too.

## Consequences

An agent can read the sign-in and also damage it, and the sandbox has network access. The developer can sign in again, and can end the old sign-in from their ChatGPT account.

A follow-up chat with a Codex run is not offered at first, and Docker sandboxes don't get Codex until someone tests them.
