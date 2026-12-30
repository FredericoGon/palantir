# From idea to merge

How one developer takes an idea to merged code with Claude Code, Isengard and Palantír. It is here to be read and compared with other ways of working. Nothing in this folder runs.

In **Flow 1** the developer and Claude turn an idea into a spec and tickets. In **Flow 2** agents build each ticket, and the developer reviews and merges it. **Flow 3** is a short way in for bugs.

Orange boxes are where the developer decides. Dashed boxes are optional.

```mermaid
flowchart TD
  subgraph F1["Flow 1: Decide"]
    idea["/whats-next<br>pick an idea from the backlog"] --> grill["/grill-with-docs<br>answer questions, docs update"]
    grill --> spec["/to-spec<br>write the spec"]
    spec --> read["Read the spec<br>edit or comment"]
    read -->|in the chat| tick["/to-tickets"]
    read -->|by an agent| plan["isengard plan<br>tickets in a PR to merge"]
    tick --> ready["Tickets<br>ready-for-agent"]
    plan --> ready
    help1["/research, /prototype, /wayfinder<br>/to-questionnaire, /codebase-design"] -.-> grill
  end
  subgraph F3["Flow 3: Bugs"]
    bug["Something broke"] -->|small or urgent| fixnow["Fix it in the chat"]
    bug -->|clear fix| bugt["One bug ticket, no spec"]
    bug -->|needs a decision| short["Short spec"]
  end
  subgraph F2["Flow 2: Build"]
    run["isengard run or watch<br>one sandbox and branch per ticket"] --> impl["Implementer"]
    impl --> rev["Reviewer<br>then the project's check"]
    impl <-->|question| ans["isengard answer"]
    rev --> pr["Review the PR<br>/review-ticket helps"]
    pr <-->|changes wanted| fix["isengard fix"]
    pr --> merge["isengard merge"]
    merge <-->|conflict| merger["Merger<br>accept again if it changes code"]
    merge --> done["Merged<br>unlocks the next tickets"]
    done --> wrap["/wrap-up<br>runs /retro"]
    night["/goodnight<br>runs Flow 2 while the developer is away"] -.-> run
  end
  ready --> run
  bugt --> run
  short --> tick
  classDef you fill:#f5a04a,stroke:#8a4b00,color:#1b1b1b
  classDef opt stroke-dasharray:5 5
  class grill,read,plan,ans,pr,merge you
  class help1,night opt
```

## What each step leaves behind

| Step | Result |
|---|---|
| Idea | A GitHub issue labelled `idea`. Agents never run it. |
| `/grill-with-docs` | Updated `CONTEXT.md` and decision records in `docs/adr/` |
| `/to-spec` | `.scratch/<feature>/spec.md` |
| `/to-tickets` or `isengard plan` | `.scratch/<feature>/issues/<NN>-<slug>.md`, each with a status and its blockers |
| `isengard run` | One branch and one pull request per ticket |
| `isengard merge` | The ticket is `done`, and tickets it blocked become ready |

## Where Palantír fits

Palantír is the window over all of it: it shows ideas, specs and tickets, starts and stops agents, and lists what is waiting for the developer (questions, fixes and merges).

## How lessons come back

| Skill | Looks at | Result |
|---|---|---|
| `/retro` | How one session went | Lessons in an inbox |
| `/retro review` | Many sessions together | A few proposed changes to skills or guidance |
| `lesson-review` | Lessons that Isengard's agents saved | One pull request to their role descriptions |

## The skills, to read

- [wrap-up](skills/wrap-up.md): is anything lost if this session closes now?
- [goodnight](skills/goodnight.md): finish the open tickets while the developer is away
- [review-ticket](skills/review-ticket.md): a verdict on an agent's pull request
- [retro](skills/retro.md) and [its review across sessions](skills/retro-review.md)
- [lesson-review](../../.claude/skills/lesson-review/SKILL.md): this one works in this repo

The skills in Flow 1 come from Matt Pocock's "Skills For Real Engineers" plugin.
