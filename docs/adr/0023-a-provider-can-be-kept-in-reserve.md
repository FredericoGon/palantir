# A provider can be kept in reserve, and is then suggested last

ADR 0012 suggests a project's providers in turn. A developer may want to save one of them, for example because they also use that subscription for other work. So a project can mark a provider as **reserve**: the suggestion takes turns among the others, and names a reserve provider only when none of the others can take the ticket, because each is below the minimum quota, not signed in or in use elsewhere. It then says why. Without the mark, nothing changes.

It is still only a suggestion: the human accepts it or picks another provider, and Isengard never switches a ticket by itself.

*ADR 0024 replaces this paragraph for the planner, and ADR 0026 for the merger.* The mark doesn't affect work that nobody is asked about. The planner, the merger and the watch keep using the primary provider, even when that one is in reserve. This looks odd, but the two settings answer different questions: which provider the developer trusts most when they aren't there to choose, and which one they would rather save when they are.

## Considered options

- **Use the order of the list as the order of preference**: rejected because the first provider is also the primary, so saving a provider would mean giving up its place as the primary.
- **Never suggest a reserve provider**: rejected because with the others used up, the suggestion would be one that can't run.
- **Suggest the provider with the most left**: rejected because it can't express that one provider should be saved, and Claude Code's figures are only as fresh as its last run.

## Consequences

The suggestion now depends on quotas, which ADR 0012 avoided because Claude Code's figures are incomplete. A quota that is unknown counts as enough, as it does everywhere else.
