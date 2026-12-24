# Spec: The reviewer reports what it checked

**Status:** draft

Set the status to `ready-for-planner` once the developer has agreed the spec. It does not depend on another feature.

Idea #233. Decisions behind it: ADR 0025 (the reviewer reports what it checked), ADR 0002 (roles belong to Isengard), ADR 0006 (every role does its own retro), ADR 0007 (Questions), ADR 0016 (the check before the pull request), ADR 0018 (the fixer), and the terms Reviewer's report, Private detail, Question, Check fix-up and Retro in `CONTEXT.md`.

## Problem Statement

A developer who opens an agent's pull request reads "The agent marked the ticket done. Review the code". It doesn't say which requirements somebody checked, how, or what was left unchecked. When the reviewer finds nothing to change it commits nothing, so its work leaves no trace at all. The developer has to check everything again, or ask an agent to.

In a public project there is a second risk: a name, another project's name or a password in the code or in a commit message becomes public the moment Isengard pushes, and no role is told to look for one.

## Solution

The reviewer ends every ticket with a short report, and Isengard puts it at the top of the pull request's description. The first line says "Ready for you", or "Look at this first" with the reason. Then comes one line per acceptance criterion saying how it was checked, or why it wasn't, followed by what the change was tried on, what the reviewer fixed, and whether it found private details.

> **Look at this first:** the page was not opened in a browser.
>
> **Requirements**
> - ✅ Login creates the private folder: *ran it, the folder has the right permissions*
> - ⚠️ The button works on mobile: *not checked, no browser in the sandbox*
>
> **Tried on:** a throwaway project, not real data
> **Fixed by the reviewer:** one missing test
> **Private details:** none found
>
> *Written by the reviewer at `1a2b3c4`.*

Before that, the reviewer looks for private details in everything the branch would publish. If it finds one it asks a Question, while nothing has been pushed yet. The developer answers that it is fine, or that it must go. In the second case the reviewer removes it from the branch's history too.

Palantír shows the first line of the report as a small label on the ticket.

There is no new role and no extra agent run, except one short request when the report is missing or can't be read.

## User Stories

### The report

1. As a developer, I want the pull request to start with "Ready for you" or "Look at this first" and the reason, so that I know where to begin.
2. As a developer, I want one line per acceptance criterion saying how it was checked, so that I can tell "ran it" from "read the code".
3. As a developer, I want a criterion that wasn't checked to say so and why, so that I check that one myself.
4. As a developer, I want a pull request with an unchecked criterion never to say "Ready for you", so that I can trust those words.
5. As a developer, I want to see what the change was tried on, so that I know whether real data was involved.
6. As a developer, I want to see what the reviewer fixed, so that I know what the first version got wrong.
7. As a developer, I want a report even when the reviewer changed nothing, so that its work is visible.
8. As a developer, I want "Look at this first" to be only a message, so that a pull request is a draft for the same reasons as today.
9. As a developer, I want a draft opened for a failed check or a human check to carry the report too, so that I don't lose it when I need it most.

### When the report is missing or out of date

10. As a developer, I want Isengard to ask the reviewer once more for a report that is missing or can't be read, so that one slip doesn't cost me the report.
11. As a developer, I want the pull request to open anyway, with "The reviewer gave no report" at the top, so that finished work isn't held back and I know nothing was vouched for.
12. As a developer, I want the report to name the commit it covers, so that I can see whether the code changed afterwards.
13. As a developer, I want the reviewer to write a new report when it fixes a failed check, so that the report describes the code I get.
14. As a developer, I want a line saying which commits came after the report, such as a retro's lesson, so that I know nobody reviewed them.
15. As a developer, I want the report left as it was after `isengard fix`, so that the fixer's comment describes the fixer's changes and the two don't mix.
16. As a developer, I want the report kept when a ticket pauses between the review and the check fix-up, so that a limit doesn't lose it.

### Private details

17. As a developer, I want the reviewer to look for passwords and keys in every project, so that none is ever pushed.
18. As a developer of a public project, I want it to look for names of people, other projects and work details too, so that none becomes public.
19. As a developer, I want a project whose visibility can't be read to be treated as public, so that a failed lookup never makes the check weaker.
20. As a developer, I want a Question before anything is pushed when a private detail is found, so that I decide.
21. As a developer, I want that Question to name the file and line but never repeat the detail, so that the Question itself can be published with the ticket.
22. As a developer, I want to answer that it is fine, so that the ticket carries on.
23. As a developer, I want to answer that it must go, and have it gone from the branch's older commits and their messages too, so that pushing the branch doesn't publish it.
24. As a developer, I want the retro and the fixer told never to write private details, so that commits made after the review don't bring one in.

### Palantír

25. As a developer, I want a label on the ticket saying "ready for you", "look first" with the reason, or "no report", so that I can choose which pull request to open first.
26. As a developer with older records or an older Isengard, I want no label rather than a wrong one, so that I can upgrade projects one by one.

### Unchanged

27. As a developer whose pipeline has no reviewer, I want no report and no warning, so that nothing changes for me.
28. As a developer, I want a plan's pull request to stay as it is, so that this feature stays small.

## Implementation Decisions

### The reviewer's instructions (`engine/roles/reviewer.md`)

- A step is added to look for private details, before "Done when". It covers the diff, the messages of the branch's commits and the ticket file. The reviewer finishes and commits its other refinements first, then asks one Question for everything it found. Values that are plainly made up, such as those in a test fixture, are not findings.
- "Done when" gains the report, for a ticket only. The report is written last, when nothing is left to commit. "Reviewing a plan" says a plan has no report and no search for private details.
- An entry says how the criterion was checked in a few words: ran it, a test covers it, read the code. It never says a thing was run when it was only read. A criterion that is not met is fixed, asked about, or left with the status the role already prescribes. The report doesn't replace any of these.
- The report never holds a private detail or pasted command output, because it is published. If one was found, the report says only that it was settled with the developer, not where it was.
- The names of the developer's other projects are not given to the reviewer. It judges by reading, so it can miss a project name that looks like an ordinary word.

### The report's format (new `engine/src/core/review-report.ts`)

- The reviewer ends its reply with JSON in a `<review-report>` tag, as the fixer does with `<fix-report>`:

  ```
  <review-report>
  {
    "verdict": "ready" | "look-first",
    "reason": "one sentence; required for look-first",
    "requirements": [
      { "criterion": 1, "text": "short wording", "checked": true, "how": "ran it, the folder has the right permissions" }
    ],
    "triedOn": "a throwaway project, not real data",
    "fixed": ["one missing test"],
    "privateDetails": "none" | "settled"
  }
  </review-report>
  ```

- `criterion` is the criterion's position in the ticket's checklist, counted from 1. Isengard counts the checklist items in the ticket file on the branch, ticked or not, and a report that lacks one of them is incomplete. For a ticket with no checklist, the reviewer lists what the ticket asks for, and at least one entry is needed.
- The module is pure. It parses the last tag, says what is missing, writes the request for a second try, works out the first line and writes the Markdown. It follows `core/fix-report.ts`.
- Isengard works out the first line, and never makes it better than the reviewer's:
  1. the project's check failed: "Look at this first: the project's check failed";
  2. the ticket is `ready-for-human`: "Look at this first", with the reviewer's reason, or "a check is left for you" if it gave none;
  3. a criterion was not checked: "Look at this first", with the reviewer's reason, or the number of unchecked criteria if it gave none;
  4. otherwise what the reviewer said.
- Every text from the report is put on one line and shortened to 300 characters. Mentions, issue references, links and HTML in it are made inert, so that a report can't notify anybody, close an issue or imitate Isengard's marker.

### Asking and keeping (new `engine/src/adapters/review-report-run.ts`, `engine/src/session.ts`)

- The report is read after each run of the reviewer on a ticket, including a check fix-up, and before its retro. It is not read when the run failed, paused or asked a Question.
- If it is missing or incomplete, Isengard resumes the same agent session once with the request. The entries of both replies are put together. If the session can't be resumed, or the second try fails or meets a limit, there is no report. The ticket carries on in every one of these cases.
- What the second try commits belongs to the reviewer's run, and its tokens are added to that run's.
- Isengard, not the agent, notes the commit the branch is at when the report is accepted.
- The report is kept in the reviewer's run record, so that a ticket that paused before its check fix-up still has it. The pull request gets the latest report of this attempt at the ticket. A check fix-up by the reviewer that ends without a report leaves the earlier one in place, with the line about later commits.
- `session.ts` and `answer.ts` already carry lint baselines that must not grow, so they only call the new modules.

### The pull request (`engine/src/session.ts`, `engine/src/core/check.ts`)

- The report goes above "Implements …", in the normal description, in the one for a human check and in the one for a failed check. The rest of the description stays.
- Its last line names the commit it covers. If the branch has commits after that one, another line lists them by short hash and subject, and says they came after the review.
- When the pipeline has a reviewer and there is no report, the description starts with "**The reviewer gave no report.** Nothing below says what was checked." This includes a reviewer that was skipped because the implementer committed nothing.
- `isengard fix` and `isengard merge` don't touch the report. The final pull request of a feature branch has none.

### Private details

- `Publisher` gains `readVisibility({ cwd })`, which asks `gh repo view --json visibility` for the repository the pull request opens in. `PRIVATE` and `INTERNAL` count as not public. Anything else, an error included, counts as public.
- Isengard asks once per session, on the host, before the first reviewer run, and only when the pipeline has a reviewer. A dry run doesn't ask.
- `buildPrompt` tells the reviewer in its Context whether to look for passwords and keys only, or for names of people, other projects and work details as well.
- The Question is an ordinary one: status `needs-info`, a `### Question <n>` entry, the outcome `asked`, and `isengard answer` resumes the reviewer. Its options are "It's fine" and "Remove it".
- For "Remove it", the reviewer takes the detail out, then replaces the branch's commits since the point where it left its base with one new commit holding the same work. That commit's message sums up the ones it replaces, without the detail. The reviewer then reads the new history once more to make sure the detail is gone. One commit is easier to get right than editing each one, and nothing was pushed, so nobody else has the old ones.
- The Question and its answer stay in the ticket file, since neither holds the detail. The answer is the developer's own text, so `isengard answer` prints a reminder that it is published with the ticket.
- The old commits stay in the developer's own Git objects until Git cleans them up, and earlier run records still name them. Neither is ever pushed.
- A new `engine/roles/shared/private-details.md` holds the rule "never write a private detail in anything you commit or that Isengard publishes". `fixer.md` includes it. The retro's instructions, which are a shared file and can't include another, get the same sentence, and a test keeps the two the same. It is an instruction only: nothing checks the result.

### Records (`engine/src/records.ts`)

- The reviewer's run record gains `report`: the parsed report and `commit`, or `null` when there was none.
- The ticket record gains `review`: `{ "verdict": "ready" | "look-first" | "none", "reason"?: string }`, with the verdict and reason the pull request shows. It is written only when a pull request was opened and the pipeline has a reviewer.
- `RECORD_SCHEMA_VERSION` goes up by one from whatever it is when this is built. Older lines stay valid.

### Palantír (`server.mjs`, `index.html`)

- `server.mjs` reads `review` from the latest ticket record that has one, checks its verdict against the known ones and passes it on.
- The label sits beside the check's marker, on the ticket card and beside the pull request of a ticket awaiting review: "ready for you", "look first" or "no report". The reason is on the card, and in the label's tooltip in the list.
- It is shown until the ticket is merged. After a fix it stays, and its tooltip says it is from before the fix.
- A record without `review` shows no label. The whole report stays on the pull request.
- The demo data gets one ticket with each label.

### Documents

- `engine/README.md`: a section on the report after "Check", the private details under "Questions", and the new record fields.
- `docs/agents/working-on-palantir.md`: the scan before every push stays. It gains a line saying that the reviewer's search doesn't replace it.

## Testing Decisions

- `engine/test/core-review-report.test.ts`, modelled on `core-fix-report.test.ts`: parsing, a missing criterion, no checklist, broken JSON, each rule for the first line, shortening, and mentions, links and HTML made inert.
- Through `run()` in `engine/test/run.test.ts` with a fake agent and a fake publisher: the description with a report, with none, with one given on the second try, with a reviewer that committed nothing, with a reviewer that was skipped, for a `ready-for-human` ticket, and for a pipeline with no reviewer. A second try that fails or meets a limit still ends in a pull request.
- `engine/test/check-with-fixup.test.ts`: a fix-up by the reviewer brings a new report, one without a report keeps the old one with the line about later commits, and a failed check is the reason on the first line.
- `engine/test/retro.test.ts`: a lesson committed after the review is listed as later. `engine/test/pause.test.ts`: the report survives a pause before the fix-up.
- `engine/test/questions.test.ts`: a private detail ends the run `asked` with nothing pushed. After "Remove it", with a fake agent that rebuilds the branch in a real Git repository, no pushed commit or message holds the detail, and the ticket finishes.
- Visibility in `engine/test/finish-publisher.test.ts`, with the stub `gh`: public, private, internal, an error and an unknown value. The prompt for each is checked in `engine/test/role-files.test.ts`, along with the shared sentence.
- `engine/test/fix.test.ts`: a fix leaves the description alone. `engine/test/plan.test.ts`: a plan has no report and is not asked for one.
- Palantír in a new `test/review-label.test.mjs`: each verdict, a record without one, an unknown one, and the label after a fix and after a merge.
- By eye: a real pull request's description on GitHub, and the labels in Palantír.
- Whether the reviewer reports honestly can't be tested with a fake agent. The trial below looks at that.

## Out of Scope

- A report, or a search for private details, on a plan's pull request.
- A second agent that checks the reviewer's own fixes. It is worth another look if bugs still get through.
- Giving the reviewer a browser or the developer's real data. The report says when they were missing.
- A program that scans for passwords, or a check of what the retro and the fixer commit.
- A list of the developer's project names for the reviewer.
- Making a pull request a draft, or stopping a merge, because of the report.
- Accepting and merging a pull request without a session. That is idea #230.

## Release and Upgrades

- It ships in a minor release, on its own or with whatever else is ready then.
- Projects can be upgraded one by one, and Palantír before or after them. An older Palantír ignores the new fields.
- The release notes say that a ticket can now stop on a Question about a private detail, also under the watch.
- Trial before the release, in a throwaway project: a ticket that can be fully checked, one with a criterion the sandbox can't check, and one with a made-up name and key planted in an early commit, answered "Remove it". For the first two, the developer compares each line of the report with what the reviewer's activity shows it did.
