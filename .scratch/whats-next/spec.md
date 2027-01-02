# What's next: choose what to pick up now

**Status:** ready-for-planner

Decision record: `docs/adr/0032-whats-next-never-repeats-the-other-views.md`. It builds on ADR 0009 (Palantír only reads tickets and ideas) and ADR 0031 (who can use Palantír). It uses the terms What's next, Loose end, Idea, Session lesson, Lesson inbox and Place in `CONTEXT.md`.

## Problem Statement

A developer with several projects wants to know what to pick up now. Palantír shows the tickets, but not the rest: a pull request opened by hand, a file never committed, a plain issue, lessons waiting for a review. Ideas are there, but closed inside each project, one at a time.

Today the developer asks an agent, which reads every project and costs tokens each time. Otherwise they open GitHub project by project, and forget what they don't look at.

## Solution

Palantír gets a fourth view, "What's next". A plain script fills it with facts, with no AI and no opinion about what matters most. It has one box for lessons and one box per project, drawn in Palantír's style. Each project's box has its map with markers, and a quest log below it with the same items.

Nothing shows twice. Tickets and plans of projects with Isengard stay in the other views. What's next says how many wait there.

## User Stories

1. As a developer, I want one view with everything I could pick up, so that I don't ask an agent or search GitHub.
2. As a developer, I want a box per project, so that I see where the work is.
3. As a developer, I want projects with something waiting for me first, so that I see them without scrolling.
4. As a developer, I want projects with nothing open shown small at the bottom, so that I know they were checked.
5. As a developer, I want a reminder of a pull request that came from no ticket, so that I don't forget it.
6. As a developer, I don't want a ticket's pull request here, so that I don't read the same thing twice.
7. As a developer, I want to see how many tickets and plans wait in the other views, so that an empty list here doesn't mislead me.
8. As a developer, I want to see work not yet on GitHub, so that I don't lose it.
9. As a developer, I want to see open issues that aren't ideas, so that they aren't lost among the ideas.
10. As a developer, I want every open idea listed, high priority first and low priority last, so that I can choose one to grill.
11. As a developer, I want to copy the command that starts a grilling, so that I can paste it into a chat.
12. As a developer, I want to read an item's full text and comments without leaving Palantír, so that I can decide on the spot.
13. As a developer, I want to open an item on GitHub, so that I can act on it there.
14. As a developer, I want to click a marker and see its quest open, and the reverse, so that the map and the list stay together.
15. As a developer, I want to see how many lessons wait, their kinds and the oldest, so that I know when a review is due.
16. As a developer, I want to copy the command that reviews them, so that I can start the review in a chat.
17. As a developer, I want fresh data when I open the view or press Refresh, and never otherwise, so that nothing moves while I read.
18. As a developer, I want to be told what couldn't be read, so that I don't take a failure for "nothing to do".
19. As a developer whose work comes from a team's issue tracker, I want the view off, so that Palantír stays as it is today.
20. As a developer on another device, I want the view to work there too, so that I can choose from the sofa.

## Implementation Decisions

### Settings

Both settings live in the gitignored `palantir.config.json` and are read again on each request, like `allowedAddresses`. The README explains them.

- `whatsNext`: `true` turns the view on. It is off when missing or `false`. Any other value leaves it off and shows a configuration error on the page.
- `sessionLessons`: optional, an object with `folder` (a path, `~` allowed) and `command` (the text to copy). Without it, the session lessons part is hidden. If it isn't valid, its part shows the error.

While the view is off, it isn't among the views, its address falls back to the default view, its data is refused, and the other views keep their list of ideas. `palantir.config.example.json` stays valid without these settings.

### The view and its data

- It is the fourth view, `?variant=D`, reached with the same arrows and keys. The Realms view stays the default.
- One new read-only address, `GET /whats-next`, returns everything. It goes through the same address check as every other read, so it also works from an allowed device.
- The page asks for it when the view opens, which includes switching to it from another view and reloading the page, and when Refresh is pressed. There is no timer, no minimum age and no cache. Returning to the browser tab is not opening the view.
- Two requests at the same moment share one reading.
- Palantír's regular redraw never touches this view.
- While the first reading runs, the view says so. During a refresh the old content stays. If a refresh fails, the old content stays with its time and a message.
- After a refresh, the quest that was open stays open if it still exists, and the page doesn't scroll.
- Projects are read in parallel, a few at a time, with a time limit on every command. One that fails or hangs never stops the others.
- Palantír changes nothing in any project or on GitHub, and doesn't run `git fetch`.

### Which projects

Git repos directly inside the projects folder, when either is true:

- Isengard is installed in it. The owner doesn't matter.
- Its `origin` is a GitHub repo owned by the account signed in to `gh`. Compare owners ignoring case, for both SSH and HTTPS addresses.

Other repos are left out without a message. If `gh` can't say which account is signed in, show the projects with Isengard and a warning that the others couldn't be checked.

### What each project lists

Three groups, always in this order: waiting (`!`), unfinished (`~`), ideas (`?`).

**Waiting**

- Open pull requests that don't belong to an unfinished ticket or plan shown in the other views. One belongs when its branch in the same repo is that ticket's or plan's branch. Use the branches from `isengard tickets --json`. If that fails, use those in the run records. A ticket that is `done` or `wontfix` no longer hides its pull request.
- Each pull request says "Draft", "Checks failed", "Checks running", "No checks" or "Ready to review".
- Only in a project without Isengard: tickets marked `ready-for-human` or `needs-info` whose blockers are all done. Their unticked steps are listed.

**Unfinished**

- Open issues without the `idea` label.
- Uncommitted files: how many, and the first six names.
- Commits on the current branch that are on no remote branch: how many.
- Only in a project without Isengard: its other unfinished tickets, with "Blocked by" when they are blocked, and specs without tickets.

**Ideas**

- Every open issue labelled `idea`.
- Order: the `high priority` label first, then the rest, then `low priority`. Oldest first within each. One with both labels counts as high.
- High priority is marked. Low priority is marked and faded.

In the other two groups, oldest come first and items without a date last.

Reading issues or pull requests stops at 200 per project. If that limit is reached, the project says that more exist.

### Counts

- The header gives the totals of the three groups, when the data was read, and the Refresh button.
- When tickets or plans wait for the developer in the other views, the header adds "N more waiting on the main page", which opens the Realms view. It counts what Isengard reports as waiting, and plans that are ready to start, ask a question or wait for review. At zero it isn't shown.
- If Isengard can't list a project's tickets, that project says they weren't counted. It isn't shown as an error when Isengard gives a normal reason, such as no feature branch being checked out.

### Ideas in the other views

While What's next is on, the Council, Chronicle and Realms views don't show their list of ideas and don't ask for it.

### Lessons

One box, "THE COUNCIL: LESSONS FROM EVERY REALM", with two parts:

- **Session lessons**, told by Gandalf: the Markdown files in the `sessionLessons` folder. The copy button gives its `command`.
- **Agent lessons**, told by Sam: the Markdown files in Isengard's lesson inbox, found as today (`ISENGARD_HOME`, or `~/.isengard`). The copy button gives `/lesson-review`, with a note that it runs in a chat in Palantír's own repo.

Each part shows the count, a pile with one small scroll per lesson (the most common kind in one colour, the others in another), the kinds with their counts, the age of the oldest, and a closed "Read the scrolls" list with the titles. At zero it says "No scrolls are waiting." A missing session lessons folder is a warning; a missing lesson inbox means zero.

A lesson's title is its `summary` field, or else its first heading, or else its file name. Its date is its `started` field, or else the first dated line in its text.

### How a project's box works

- At the top, the project name is the title, written as the other views write it. The place name is small, on the right just above the map.
- Every item has a marker on the map and a row in the quest log. Clicking either opens that quest and highlights its marker; clicking an open one closes it. Only one quest is open per project.
- At first, a project's first waiting item is open. A project with nothing waiting starts with all closed.
- Clicking a marker scrolls to its quest only when it is out of sight. Clicking a row never moves it under the pointer.
- Markers spread over the tiles where characters can walk, as far apart as possible. If there are more items than fit, the map shows the first ones and the quest log lists them all.
- Projects with waiting items come first, by how many, then by total items. Projects with no items and no warnings are small boxes at the bottom, with a strip of their map and the place's quiet line.

An open quest has four parts, top to bottom:

1. **Title bar**: the sign, the title, its tag below, and the age on the right.
2. **Number strip**: the reference, such as `#12` or `PR 34`, and when it was added or last touched.
3. **Text**: about the first 260 characters as plain text, or the unticked steps.
4. **Buttons**: "Open" (GitHub, in a new tab), "Copy grill command" (ideas only, the same text as today's button), and a small expand button on the right. Parts with nothing to show are left out.

The expand button opens a window over the page with the whole text and the comments, and the same buttons. Escape, the close button or a click outside closes it, and focus returns to the expand button.

There are no other actions: no merge, answer, plan or run.

### Text from GitHub and files

All of it is untrusted. Escape every title, label, name and text. The window renders simple Markdown: headings, lists, tasks, tables, quotes, code, bold, italics and links. Raw HTML shows as text. Links open only `http` and `https` addresses. Images are never loaded; they show as links.

### Look

The look was settled with a mockup that is not in the repo. Follow these values:

- Page: `#2b2944` with a small dot pattern (`#34325a`, every 8px), always light windows. Ink `#202030`, window `#f8f8f0`, muted text `#5e5e74`.
- Windows: the double pixel border the other views use, with 16px of padding.
- Titles, signs, references and buttons: Press Start 2P. View title about 18px, project title 16px, lesson box title about 12px, button text about 10px.
- All other text: Atkinson Hyperlegible, 17px, line height 1.4, tags in bold. Load it the way the other fonts are loaded, with a system font as fallback.
- Project boxes: a grid with columns of at least 440px, 20px apart, one column on a narrow screen. Lesson parts: at least 340px. Quiet boxes: at least 230px, their map strip 56px high and slightly faded.
- Markers: 34px squares with a 3px ink border and a small pointer below. Waiting is yellow `#f8d040` and bobs gently, unfinished is pink `#f0a0a0`, ideas are white, low priority is faded. The open one is dark with a yellow sign and border, larger, and still.
- Closed rows: waiting `#fff6cf` with a thicker border, unfinished `#fdeeee`, ideas white.
- Open quest: title bar in ink with white text and a yellow sign; number strip `#ece6d2`; text on white; a dashed line above the buttons.
- Buttons: white with a 2px ink border, yellow on hover.

Every marker, row and button works with the keyboard, has a visible focus and a name for screen readers. With reduced motion, markers don't bob. Nothing scrolls sideways at 375px wide.

### Demo mode

With `demo=1` the view is available whatever the settings say, and shows made-up projects, items and lessons covering every kind of row, a warning, a quiet project and a crowded map. It reads nothing real.

## Testing Decisions

- Test what a developer sees, through the two seams the existing tests use: the real server over HTTP, with temporary projects and fake `gh` and `isengard` programs, and the page's own drawing code fed with data.
- Settings: on, off, missing, invalid, and changed without a restart. Off means the view, its address and its data are all unavailable, and ideas stay in the other views.
- Projects: each rule for including one, both address forms of `origin`, owners in different case, a repo of someone else with and without Isengard, and `gh` not signed in.
- Pull requests: on an unfinished ticket's branch, a plan's branch, a finished ticket's branch, a branch of no ticket, and with `isengard tickets` failing.
- Ideas: the full order, both labels together, and the 200 limit.
- Work not on GitHub: changed and untracked files, unpushed commits, a branch with no remote branch, and a clean project.
- Projects without Isengard: waiting, blocked and finished tickets, and a spec without tickets.
- Lessons: each source for title and date, an empty folder, a missing folder, and the setting missing.
- Failures: one project failing or hanging leaves the others complete and shows its warning.
- Updates: one reading on opening and one per Refresh, none from the regular redraw, and one shared by two requests at once.
- Untrusted text: HTML, scripts, `javascript:` links and images in titles, texts and comments.
- Before merging the page's tickets, look at demo mode at full width and at 375px, and try the keyboard. Then try it on real projects and compare the counts with `git`, `gh` and the other views.
- Fixtures use made-up projects and people only.

## Out of Scope

- A recommendation of what to do first, or any other use of AI.
- Acting on tickets, plans or pull requests from this view.
- A team's issue tracker, such as Jira: idea #455.
- Copies that are behind GitHub, and branches other than the current one.
- Notifications, or updating by itself.
- Starting a chat or a terminal from this view.
