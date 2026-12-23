# 03: The activity panel follows a live run to its end

**What to build:** while a run is live, the open panel shows new activity as it happens. When the run ends, the panel stays on it, shows its outcome and then its retro, and offers the next agent on the same ticket. See "The activity panel" in `.scratch/agent-activity/spec.md`.

- **Following:** new entries every 2 seconds, with the newest in view. Scrolling up stops that and shows **Jump to latest**, which starts it again. Expanded commands stay expanded.
- **The end:** the outcome, then the retro's activity as it is written. Asking stops once the run and its retro are over, or when the panel closes.
- **Next agent:** a link appears when another run on the same ticket starts. The panel never switches by itself.
- **A failed request** says so in the panel and doesn't clear what is shown; the next one that works carries on.
- **Demo:** a live run's activity grows, and one run ends and is followed by another.

Covers stories 4, 8, 9 and 10.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] Over HTTP, activity grows when lines are added to a log, and its status and retro change when the run ends
- [ ] When to keep asking is tested for a live run, a finished run whose retro is still going, a finished run without a retro, and a closed panel
- [ ] A quiet live run isn't taken for a finished one while its session still runs
- [ ] Choosing the next run is tested: same ticket and started later, never another ticket's run or the retro
- [ ] Scrolling up isn't undone by new entries, and expanded commands stay expanded
- [ ] An answer that arrives after the panel moved to another run is dropped
- [ ] `npm test` at the root passes

## Comments
