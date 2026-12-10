# 06: Palantír shows a project's ideas, with a Copy button

**What to build:** `GET /ideas?project=<name>[&refresh=1]` runs `gh issue list --label idea --state open --json number,title,body,createdAt,url` in the project's folder (`shell: false`) and returns the open ideas, cached per project for 5 minutes; `refresh=1` bypasses the cache (spec, "Endpoints" and "Palantír page"). When the project has no GitHub remote, or `gh` is missing or not signed in, it returns a short reason instead. `/state` never calls GitHub. The project view gains an ideas part that loads when opened: number, title and age, the body expandable (minimal Markdown, HTML escaped), a link to the issue, and a refresh button. Each idea has a Copy button that writes `/grill-with-docs idea #<number> in <project>: <title> (gh issue view <number>)` to the clipboard. Palantír never writes to GitHub. Demo mode fakes a few ideas and a project whose ideas fail.

**Blocked by:** 04

**Status:** done

- [x] `/ideas` returns open ideas from `gh`, cached for 5 minutes, refreshed on request
- [x] A project without a GitHub remote, or without a working `gh`, returns a short reason the page shows
- [x] Council and Realms show ideas on demand, with body, link and refresh
- [x] The Copy button puts the prompt above on the clipboard
- [x] Nothing is written to GitHub, and `/state` never calls it
- [x] Demo mode fakes ideas and a failing project
- [x] Tested through `/ideas` with a stub `gh` on the path
- [x] Checked by eye against this repo's real ideas (Palantír with `PORT=4399`)

## Comments

- Needs a human: the last criterion (check by eye against this repo's real ideas, `PORT=4399`) is unticked. Here `gh` is not signed in and there is no browser, so I only ran the server against this folder (it returned "gh is not signed in (run `gh auth login`)"), and never looked at the page. Please open Palantír with `PORT=4399`, open IDEAS in Council and Realms, and check the list, expanding body, GitHub link, refresh and Copy (`/grill-with-docs idea #<n> in <project>: <title> (gh issue view <n>)`). Also check demo mode (every fourth fake project's ideas fail).
- Fixture: the stub `gh` in `test/ideas.test.mjs` prints the real signed-out message from `gh`, but its JSON for a signed-in `gh issue list` is hand-written from the documented fields, since no real output was available. Compare against real output when you check by eye.
- Decisions: failures return 200 with `ideas: []` and a `reason`; only successes are cached; the ideas part sits after the tickets list in both Council and Realms and loads on first open.

**Checked by eye on 2026-12-10**, in Council, Realms and demo mode, with `PORT=4399` against the real projects folder. This repo listed its 13 open ideas from a signed-in `gh` (same fields as the stub), a second open came from the cache, a project with no GitHub remote showed "this project has no GitHub remote", and an idea's body expanded with HTML shown as text. The Copy prompt for #52 was `/grill-with-docs idea #52 in palantir: The Council of Elrond: a multi-voice grilling mode for Flow 1 (gh issue view 52)`. Fixed in review:

- An idea's title, age, link and Copy ran together on one line with no space. The title now has its own line, with age, link and Copy spaced below it.
- Copy failed in the in-app browser, which refuses the Clipboard API. It now tries the older copy command first (while the click still counts), then the Clipboard API, and if both are refused shows the prompt as selectable text to copy by hand. "Copied" now stays for 3 seconds instead of vanishing at the next redraw.
