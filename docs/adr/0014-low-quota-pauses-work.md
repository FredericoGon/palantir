# When a provider's quota is low, Isengard waits for the reset and never switches provider

*ADR 0030 changes this for Antigravity: Isengard tries the role's second model before it waits. The rest stands.*

Before every run, Isengard looks at what is left on the limits that apply to that role's model. If one of them is below a minimum (10% by default), the run doesn't start. A ticket whose first role can't start is skipped. A ticket that already has finished work is paused: its branch is kept, and the pipeline continues from the next role after the reset, on the same provider. The session goes on to its other tickets, checking each one.

An unknown quota never holds a run back. Claude Code only reports its limits during a run, so blocking on an unknown figure would stop a project that has never run from ever starting. The check lowers the number of runs that die halfway; it can't prevent them all, because a run that starts just above the minimum can still use up what is left.

A watch may start this work again by itself, which changes the rule in ADR 0008 that it never retries on its own. A limit is the one failure that goes away without anybody changing anything, at a time the provider usually states. The watch continues a paused ticket after the reset. It retries a first role that ran into a limit only once, because that run starts over and could use up a whole window again. Without a known reset time it does nothing until a human acts.

## Considered options

- **Continuing on the other provider**: rejected again, as in ADR 0012. It would spend the limit the developer was saving, without asking. It also moves a ticket between providers halfway, which that decision rules out.
- **Only explaining the failure, without checking first**: rejected because the work done before the limit is already paid for. In the runs that led to this decision, sessions also went on to start more tickets on a limit that was already used up.
- **Checking once per ticket**: rejected because the implementer can use up the quota the reviewer needs, and the two may run on models with different limits.
- **Ending the session at the first low limit**: rejected because other tickets may run on another provider, or on a model with its own limit.
- **Blocking when the quota is unknown**: rejected for the reason above.
- **Treating a paused ticket as failed**: rejected because a failure needs a human, and a paused ticket only needs time.

## Consequences

Paused is a new way for a ticket to end a session, so the records, `isengard tickets` and Palantír all have to know it. A paused branch looks like one awaiting review, so Isengard has to tell them apart by its records and by whether a pull request is open.

Isengard has to know which limits apply to a model. Antigravity reports them by group of models, and a model Isengard can't place counts as unknown. The human can always start anyway with `--ignore-quota`, or turn the check off for a project.
