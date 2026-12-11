# A ticket runs on one provider, chosen by the human, and Antigravity only inside bwrap

A project can list more than one provider, the first being the primary. When it lists two, `isengard run` (and Palantír's Run) shows what is left on each and asks which one a ticket runs on, suggesting an alternating split. The whole ticket stays on that provider: its roles, their retros, and a resume after a Question, because an agent session can't move between providers. The watch has nobody to ask, so it uses the primary. This lets a developer spread work over two subscriptions without editing the configuration for every run.

Isengard asks rather than decides because it can't see both sides equally: Antigravity reports what is left on request, while Claude Code only mentions its limits in passing during a run. A choice made from half the figures would look more reliable than it is.

Antigravity runs through its own unmodified command line, which its terms permit, and only in the `bwrap` sandbox. It uses a sign-in made for Isengard alone, kept in Isengard's home. The sandbox of an Antigravity ticket gets that one token file, read-only, and no Claude Code credentials; other sandboxes never get the file.

## Considered options

- **`no-sandbox`, using the developer's own Antigravity sign-in** (the prototype): rejected because it gives agents the developer's whole machine, and the sandbox setting covers the project, so Claude Code's agents would lose their sandbox too.
- **Antigravity's own `--sandbox`**: rejected because, with permissions skipped as unattended runs need, an agent can ask to leave it and is let out.
- **Sharing the system's password store or the whole Antigravity folder with the sandbox**: rejected because they hold other credentials and past conversations.
- **One provider per role**: rejected because it fixes the split in advance; the developer wants to balance ticket by ticket.
- **Choosing automatically from quotas, or switching when one runs out**: left to the model router, for the reason above, and because a silent switch would spend the limit the developer was saving.

## Consequences

Read-only stops an agent changing the token, not reading it, and the sandbox has network access. This is the same exposure the Claude Code token already has, but the Antigravity sign-in also grants Google Cloud access, so a leak could reach further. The developer can revoke it from their Google account.

Palantír asks for one value at run time, which ADR 0009 had ruled out; every other setting still comes only from the configuration. The terms tie a plan to one person, so Isengard supports one sign-in per provider and nothing that pools accounts.
