# 06: Palantír shows a project's ideas, with a Copy button

**What to build:** `GET /ideas?project=<name>[&refresh=1]` runs `gh issue list --label idea --state open --json number,title,body,createdAt,url` in the project's folder (`shell: false`) and returns the open ideas, cached per project for 5 minutes; `refresh=1` bypasses the cache (spec, "Endpoints" and "Palantír page"). When the project has no GitHub remote, or `gh` is missing or not signed in, it returns a short reason instead. `/state` never calls GitHub. The project view gains an ideas part that loads when opened: number, title and age, the body expandable (minimal Markdown, HTML escaped), a link to the issue, and a refresh button. Each idea has a Copy button that writes `/grill-with-docs idea #<number> in <project>: <title> (gh issue view <number>)` to the clipboard. Palantír never writes to GitHub. Demo mode fakes a few ideas and a project whose ideas fail.

**Blocked by:** 04

**Status:** ready-for-agent

- [ ] `/ideas` returns open ideas from `gh`, cached for 5 minutes, refreshed on request
- [ ] A project without a GitHub remote, or without a working `gh`, returns a short reason the page shows
- [ ] Council and Realms show ideas on demand, with body, link and refresh
- [ ] The Copy button puts the prompt above on the clipboard
- [ ] Nothing is written to GitHub, and `/state` never calls it
- [ ] Demo mode fakes ideas and a failing project
- [ ] Tested through `/ideas` with a stub `gh` on the path
- [ ] Checked by eye against this repo's real ideas (Palantír with `PORT=4399`)
