# A follow-up chat is a read-only copy that Isengard opens and doesn't record

A developer can reopen a finished run's conversation to ask its agent why it did something, with `isengard chat <ticket>` (Palantír's **Chat about this run** button). Three rules hold:

- **It is always a copy.** Isengard resumes the original for retros, check fix-ups and answered Questions, so anything said in it would reach later work without anyone seeing it.
- **The agent can read but not change anything.** Isengard starts the provider with only reading allowed, and without the developer's connected services. A chat runs in the project's main folder with no sandbox, so this is what keeps it safe.
- **Isengard keeps no record of it.** It takes no claim, and its tokens are not in any total. The copy stays in the provider's own history.

It is an Isengard command and not something Palantír does itself, because only Isengard knows where each provider keeps its conversations and how to make each one read-only.

## Considered options

- **Let the agent make changes in the chat**: rejected because the changes would skip the ticket's branch, its check and its review. The fixer and a retry already cover this.
- **Offer the original as well as a copy**: rejected because it is easy to pick by mistake, and the damage shows only in a later run.
- **Run the chat in the ticket's sandbox**: rejected because the branch may be gone and starting one is slow, while a read-only agent has little need of it.
- **Record chats in the run records**: rejected because a chat does no work on the ticket, and Isengard would have to stay in the middle of it to count tokens.

## Consequences

The read-only rule rests on each provider's own options, which can change between versions: the tests check the exact options, and a human tries them again when a provider changes them. A provider without a way to forbid writing gets no follow-up chat. Reopening a copy directly in the provider's program, without Isengard, is not read-only. Antigravity can't fork a conversation, so Isengard copies the file and each run has one chat, which a second one continues.
