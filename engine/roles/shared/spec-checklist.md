# Spec checklist

A spec can be split into tickets without the person who wrote it in the room when it holds the following. A spec that lacks an item the split does not depend on is still fine.

- **Problem statement**: who is affected, what they cannot do today, and why it matters.
- **Solution**: what the feature does once built, in a few paragraphs.
- **User stories**: numbered, each in the form "As a <who>, I want <what>, so that <why>". Every behaviour the feature needs is covered by a story, because the split checks that each story lands in a ticket.
- **Implementation decisions**: the files, modules, data formats, commands and settings that change or are added, and the decisions behind them. Name them; do not leave the planner to find where the change goes.
- **Testing decisions**: which behaviour is tested, through which entry point, with which fixtures (and where real output for them comes from), and what is checked by eye instead.
- **Out of scope**: what the feature deliberately does not do, so the split does not add it.
- **Release and upgrades**: the version it ships as, what must be upgraded and in what order, and any trial run, when there are any.
