# Issue tracker: Local Markdown

Issues and specs for this repo live as markdown files in `.scratch/`.

## Conventions

- One feature per directory: `.scratch/<feature-slug>/`
- The spec is `.scratch/<feature-slug>/spec.md`
- Implementation issues are one file per ticket at `.scratch/<feature-slug>/issues/<NN>-<slug>.md`, numbered from `01`, never a single combined tickets file
- `Blocked by:` takes same-feature ticket numbers and full IDs using the feature folder name, for example `**Blocked by:** 01, csv-export/03`. `csv-export/3` is equivalent to `csv-export/03`. Use `None` or leave the value empty for a ticket with no blockers.
- Triage state is recorded as a `Status:` line near the top of each issue file (see `triage-labels.md` for the role strings)
- Comments and conversation history append to the bottom of the file under a `## Comments` heading

## Bug tickets

A bug too big to fix on the spot gets a ticket, usually with no spec: `.scratch/<bug-slug>/issues/01-<slug>.md`. Write a short `spec.md` first only when the bug needs several tickets or a design decision. The agent sees only the ticket, so it must stand on its own.

```markdown
# 01: <the right behaviour, in one line>

**Type:** bug

**What to fix:** <what goes wrong, and for whom>

- **Reproduce:** <the steps or command, and the input>
- **Expected:** <what should happen>
- **Actual:** <what happens, with the exact message or output>
- **Where:** <the suspected file or function, or "unknown: find the cause first">
- **Unchanged:** <what the fix must not touch>

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] A test covers the bug and fails on the old code
- [ ] <the expected behaviour, as something that can be checked>
- [ ] The cause is written under `## Comments`
- [ ] The project's checks pass
```

The `Type:` line is for readers and searches: Isengard ignores it. Scrub real output before pasting it, as `working-on-palantir.md` says.

## When a skill says "publish to the issue tracker"

Create a new file under `.scratch/<feature-slug>/` (creating the directory if needed).

## When a skill says "fetch the relevant ticket"

Read the file at the referenced path. The user will normally pass the path or the issue number directly.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a file with one **child** file per ticket.

- **Map**: `.scratch/<effort>/map.md` (the Notes / Decisions-so-far / Fog body).
- **Child ticket**: `.scratch/<effort>/issues/NN-<slug>.md`, numbered from `01`, with the question in the body. A `Type:` line records the ticket type (`research`/`prototype`/`grilling`/`task`); a `Status:` line records `claimed`/`resolved`.
- **Blocking**: a `Blocked by: NN, NN` line near the top. A ticket is unblocked when every file it lists is `resolved`.
- **Frontier**: scan `.scratch/<effort>/issues/` for files that are open, unblocked, and unclaimed; first by number wins.
- **Claim**: set `Status: claimed` and save before any work.
- **Resolve**: append the answer under an `## Answer` heading, set `Status: resolved`, then append a context pointer (gist + link) to the map's Decisions-so-far in `map.md`.

## Backlog: GitHub Issues labelled `idea`

Ideas that haven't been grilled yet live in this repo's GitHub Issues with the `idea` label. They are not tickets: never create tickets as GitHub issues, never treat an issue as ready work, and never apply the triage statuses to issues.

- An idea leaves the backlog when `/grill-with-docs` starts on it. Read it with `gh issue view <number>`.
- Once its spec is committed to `.scratch/<feature-slug>/spec.md`, close the issue with a comment linking to that folder. From then on the spec is the source of truth.
- This repo is public: an issue must not name other projects, people or work details.
