# 07: Chronicle shows outcomes and lost sessions

**What to build:** On Chronicle's timeline, each run's bar is coloured by its outcome, taken from its record when it has one. Hovering a bar shows that run's role, model, outcome, duration and tokens. A lost session is drawn as a broken bar, so it can't be mistaken for a finished one. Demo mode shows all of these.

**Blocked by:** 05, 06

**Status:** done

- [x] Bars are coloured by the run's outcome: committed, no commits, failed, or still running. A reviewer's `no-commits` reads as "no changes", not as a problem
- [x] Hovering a bar shows the run's figures, with "—" for unknown tokens
- [x] A lost session's run shows as a broken bar
- [x] Demo mode shows each outcome and a lost session

## Comments

Fixed before merge, found by checking Chronicle against real runs: Isengard's runs log no `Agent:` line, so Palantír couldn't tell their role and never matched them to their records (ticket 05's tests used hand-made logs that had the line). A log is now matched to its record by the end of its file name, which Sandcastle writes as `sandcastle-<branch>-<run name>.log`, and version 1 records match too, with unknown tokens.
