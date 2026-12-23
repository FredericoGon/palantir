# 03: The activity panel follows a live run to its end

**What to build:** while a run is live, the open panel shows new activity as it happens. When the run ends, the panel stays on it, shows its outcome and then its retro, and offers the next agent on the same ticket. See "The activity panel" in `.scratch/agent-activity/spec.md`.

- **Following:** new entries every 2 seconds, with the newest in view. Scrolling up stops that and shows **Jump to latest**, which starts it again. Expanded commands stay expanded.
- **The end:** the outcome, then the retro's activity as it is written. Asking stops once the run and its retro are over, or when the panel closes.
- **Next agent:** a link appears when another run on the same ticket starts. The panel never switches by itself.
- **A failed request** says so in the panel and doesn't clear what is shown; the next one that works carries on.
- **Demo:** a live run's activity grows, and one run ends and is followed by another.

Covers stories 4, 8, 9 and 10.

**Blocked by:** 02

**Status:** done

- [x] Over HTTP, activity grows when lines are added to a log, and its status and retro change when the run ends
- [x] When to keep asking is tested for a live run, a finished run whose retro is still going, a finished run without a retro, and a closed panel
- [x] A quiet live run isn't taken for a finished one while its session still runs
- [x] Choosing the next run is tested: same ticket and started later, never another ticket's run or the retro
- [x] Scrolling up isn't undone by new entries, and expanded commands stay expanded
- [x] An answer that arrives after the panel moved to another run is dropped
- [x] `npm test` at the root passes

## Comments

- `GET /activity` now checks `.isengard/status.json` via `readSession(..., { withActions: false })` and `findSessionLog()` (and `scan()` uses the same `sessionRoleWorking()` check) so a quiet live run or quiet live retro (> 90s since last log write) stays `running` while its session is actively working on that role. `GET /activity` also returns `outcome` (from the run record when written) and `sessionActive` so the panel keeps polling across the brief gap between the main log ending and `-retro.log` appearing.
- The activity panel polls every 2 seconds while `shouldPollActivity` holds (live run, live retro, or active session before retro starts) and stops once the run and retro end or the panel closes. Failed polls show a notice in `#act-notice` without clearing `#act-body` and keep retrying on the next tick.
- Scrolling up pauses auto-following and reveals **Jump to latest** in `#act-foot`; new entries preserve `scrollTop` and keep expanded tool `<details data-act-tool="...">` open. When another run on the same ticket starts later (`nextRunFor`), a **Next agent** link appears without switching the panel automatically.
- In demo mode, live runs grow every 2 seconds and each project's first run (`implementer`) ends after 12 seconds, runs a live retro until 18 seconds, and is then followed by a live `reviewer` run on the same ticket.
