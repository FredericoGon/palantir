# Spec: A cheaper, better-informed second review

**Status:** planned

[Palantír issue #315](https://github.com/FredericoGon/palantir/issues/315)

The trial is finished and its rules were kept. See [second-review-effort/01](issues/01-review-the-live-trial.md) for the results and the decision.

## Problem

During `/goodnight`, a second reviewer from a different provider checks the finished pull request before it can merge. A high-effort review can spend a lot of quota on a straightforward change. A diff alone can also lead to false alarms when it omits the callers of a changed function.

## Review rules

- **Start with lower effort** for changes whose expected behavior is clear and easy to verify from the diff and its immediate context. Examples include wording fixes, tests that add coverage, and small user-visible changes such as adding an install hint to an existing disabled-button message. Use the effect of the change to decide. There is no line-count cutoff.
- **Start deeper** for changes to merge rules, permissions, credentials, stored data, or behavior shared across components. A short change can affect any of these.
- **Give the second reviewer context at either effort.** Include the ticket criteria, exact pull request commit, diff, and relevant callers and tests. Confirm that any reported blocker is new or made worse by the change, unless the ticket explicitly requires fixing it.
- **Escalate a lower-effort review** when a criterion remains unverified, an affected caller is unaccounted for, or a plausible blocker cannot be settled from the code and tests. Supply the missing context first. If material uncertainty remains, run a deeper review. If a deeper review is unavailable or leaves the concern unresolved, `/goodnight` parks the ticket.
- Run the existing project checks and verify real behavior at either effort. The review and merge still refer to the exact commit reviewed. A fix gets reviewed again at its new commit.

## Five-PR trial

Apply the trial rules in `/review-ticket` when `/goodnight` calls it. Use the next five distinct pull requests eligible for lower effort. A deeper follow-up on the same pull request is part of that trial entry.

For each trial entry, record why it qualified, the reviewer and effort used, whether a deeper pass was needed and why, and anything that checks or a later review caught that the cheaper pass missed. Record quota before and after the second review when the provider exposes it.

After five entries, summarize whether the lower-effort passes appeared to save quota, how often they needed another pass, and what they missed. Use the evidence to decide whether to keep, narrow, or drop the trial rules.

## Scope

The trial applies only to the extra review that `/goodnight` requests through `/review-ticket`. Isengard's built-in reviewer and interactive reviews continue to use their existing review rules.
