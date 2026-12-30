# Goodnight

> Reference copy, for reading only. Its scripts and paths are not in this repo.

**When it runs:** Finish the open tickets while I'm away, overnight or for a few hours - implement, review, fix and merge, spending Antigravity and Codex before Claude Code.

the developer is going away: to sleep, or out for a few hours at any time of day. Work **unattended** until every ticket in scope is merged or parked, then hold a short retro and leave a report. A turn that ends with a question in the chat wastes the time away: decide it or park it, and ask on the phone when the developer is out.

**Away time**: how long the developer says they'll be gone ("5 hours", "back at 18:00"); without one, assume 8 hours. Check the clock with `date` at the start and work out when they are **back**. Finishing early is fine. About 30 minutes before the developer is back, start no new ticket: finish or cleanly pause what is running, so the report is waiting. If the developer returns early, tell them where things stand and ask whether to continue.

**Out or asleep**: if the developer says they are going to sleep, send nothing to their phone. Otherwise assume they are **out** and can answer short questions there (see "Ask on the phone").

**Scope**: the features or tickets named in the arguments, otherwise the open tickets of the project this session is working on, including those that become ready as their blockers merge. Backlog ideas and specs not yet split into tickets stay as they are.

**Authority**: by typing this command the developer accepts, for this absence and this scope, every pull request that passes the review in step 3. This is the exception to "the developer reviews each PR" and "merge only when the developer asks". All other project rules still hold, including privacy scans on public repos and friends' remotes.

## 1. Preflight

Do this at once, while the developer may still be at the keyboard.

- Read the project's `CLAUDE.md` and the docs it points to on running agents and reviewing pull requests.
- Keep the computer awake: `request_keep_awake` with `until: "session_idle"` in the desktop app; elsewhere, run the long commands under `systemd-inhibit --what=idle:sleep`.
- Check `gh auth status`, the checkout (base branch, clean, up to date), running sessions or watches, and each provider's sign-in and quota.
- List the tickets in scope with their blockers.
- Start a **log** in the session's scratch folder, outside any repo. Add a line as things happen: the start, end, provider and outcome of each run, fix and merge, and every wait, retry, surprise, workaround and decision. The retro and the report are written from it, since early details may be gone from context by then.

Post one short message: when you expect the developer back, the tickets, the provider plan, whether you will ask on the phone, and anything only the developer can unblock (a sign-in, a permission). Then continue without waiting for a reply.

## 2. Spend quota in order

Three subscriptions, in this order: **Antigravity and Codex first, Claude Code last**.

- Read quotas before each ticket: `isengard quota --json`, or `agy usage` for Antigravity alone. For Antigravity only the group of the model in use counts (Gemini, or Claude and GPT).
- Choose between Antigravity and Codex by whichever has more left on its tightest limit. Below 10% on any limit that applies, a provider is out until that limit resets.
- Before starting a ticket, compare what is left **above** the 10% floor with what the previous ticket cost on that limit (the quota before minus after). If it doesn't cover a whole ticket, treat the provider as out: a run that crosses the floor pauses before its reviewer. Before the first ticket, estimate the cost from the project's recent runs, or assume 3% of a weekly limit.
- When both are out, wait if one resets within about an hour and that leaves time to finish before the developer is back. Otherwise use Claude Code, and note why in the report.
- When all three are out, wait for the first reset before the developer is back; with none, park the rest.
- **Name the provider every time**: `isengard run <feature>/<NN> --provider <name>`, and `--provider <name>` on `isengard merge` too. `alternate` and `isengard watch` can choose Claude Code unless the project marks it `reserve`.
- A started ticket stays on its provider, fixes included. A paused one continues there after the reset. Leave `--ignore-quota` unused.
- A project's `providers` list decides which providers its code may go to. If it lists only Claude Code, use that and say so in the report.

This session spends Claude Code quota too, so keep it thin: run long commands in the background and let their exit wake you, read summaries and failing lines instead of full logs, and give second opinions and diagnosis to the other two instead of Claude subagents:

```bash
codex exec -s read-only -C <worktree> -o <answer-file> - < <prompt-file>
agy --mode plan --model <model> --print-timeout 10m -p "$(cat <prompt-file>)" < /dev/null
```

Unattended, `agy` is refused every shell command, so put the ticket and the diff in its prompt (over about 100 KB, use Codex).

## 3. Work each ticket

Take ready tickets in dependency order. Run Isengard as the project does (`npm run isengard -- …` in palantir, `npx --no isengard …` elsewhere). Without Isengard, use a branch and a pull request per ticket, implemented with `codex exec -s workspace-write` in a worktree.

1. **Implement**: run the ticket. If the agent asks a Question, answer it with `isengard answer` when it is a small decision; otherwise park.
2. **Review** with `review-ticket` ([shared instructions](review-ticket.md)). Ask for a second review from a different provider. Use the verdict for the fix or merge step, and pass the exact reviewed commit to merge.
3. **Fix** real problems with `isengard fix`, then review the new commits: no reviewer runs after a fix. After two failed fixes, park.
4. **Merge** with `isengard merge` once the review is clean and checks are green.
5. Update the local base, rebuild what the project says to rebuild, and take the next ready ticket.

A ticket is finished when its pull request is merged and its status is `done` on the base branch. If the base branch itself breaks, repairing it comes before any other ticket.

### `isengard fix` and `isengard merge` come first

In a project with Isengard, use these two for every change to a ticket's open pull request and for every merge. They run in a sandbox, run the project's check, keep records and clean up, and they save this session's Claude Code quota.

**`isengard fix <ticket> --note-file <file>`** changes an open pull request.
- Use it for review findings, failing GitHub checks, and a ticket that ended `check-failed` (run it bare: it gets the failing output by itself).
- Put all the findings of a review in one note, each with its file, what is wrong and what right looks like.
- It runs on the ticket's own provider and can't be moved. If that quota is low, work on other tickets until the reset.
- It doesn't apply to a plan, a ticket with an open Question (`isengard answer`), a kept branch with no pull request (`isengard retry`), or a pull request that is only behind or in conflict (`isengard merge` handles that).

**`isengard merge <ticket> --head <reviewed sha> --provider <name>`** takes an accepted pull request to the end: updates the branch, checks it, merges and cleans up.
- Use it for branches that are behind or conflicting too, without updating them first. An agent, the merger, starts only for a conflict, a failed check, or a branch that is behind in a project with no `check`.
- `look-again`: the merger changed something. Review that part, then merge again with the new commit.
- `not-merged`: read the reason. A broken base is repaired first; a check that fails because of the ticket goes to `isengard fix`; a moved base or a timeout gets another merge.
- `asked`: answer with `isengard answer`, or park.

Both hold the project while they work, so run, fix and merge take turns.

Do it by hand (your own commit, `gh pr merge`) only when the command doesn't apply, or refuses or fails for a reason you can't clear, and never to get around a failed check or a refusal that protects something. Log each manual case with the reason.

## Decide or park

**Decide** when the choice is small: easy to undo, inside the ticket's intent, and consistent with the spec, `CONTEXT.md` and ADRs. Take the simplest option and log it with its reason.

**Park** when it changes what the product does beyond the spec, contradicts an ADR, or needs the developer's eyes, accounts or money. Write down the question, the options and your recommendation, leave the work on its branch, and continue with every ticket that doesn't depend on it. A `ready-for-human` ticket is parked unless its check is one you can truly perform; only then use `--checked`.

Always parked for the developer: publishing releases or packages, deploying, spending money, changing credentials or permissions, loosening a coding standard or skipping a check, force-pushing, and deleting data or unmerged work. A blocked permission is parked too, not worked around.

### Ask on the phone

When the developer is out, park as above **and** ask, then carry on with other tickets. Only this session asks. Agents inside Isengard never use Telegram: their Questions come to you, and you decide, park or ask.

- **Quick question** (clear from a few lines): run this in the background, with the minutes left until the developer is back:

  ```bash
  ask-phone "<ticket>: <question>. I recommend <option>, because <reason>." --options "<A>" "<B>" "Leave it for later" --timeout <minutes>
  ```

  Its exit wakes you with the answer. Log it, then pick the ticket up again when the current step is done. "Leave it for later", exit code 3 or an error keeps it parked; never take them as a yes.
- **Longer question** (needs a diff, a screenshot or a real explanation): write it in this chat first, with the options and your recommendation. Then run `message-phone "<ticket>: <the question in one line>. Details are in the session <session title>." --url https://claude.ai/code --label "Open Claude"`. The developer answers in the session through Remote Control, so a message from them there may be that answer, not a return.
- **Few messages**: ask only what would otherwise stay parked, and group related questions. Ask each one once, with no reminders. Never include secrets.
- **What a tap can approve**: product and design decisions, merging a named pull request, and publishing a named package at a named version (`npm-phone publish`; npm still asks the developer for its own approval). Name the action and its target in the question; the answer covers only that. Everything else on the always-parked list waits until the developer is back at the computer.
- **Nothing left but open questions**: go on to the retro and the report without waiting. An answer that arrives later wakes you: do that work if time allows, then correct the report.
- **Finished**: once the report is posted, send one `message-phone` message with the number of tickets merged and parked, and the same button.

## 4. Retro

When every ticket in scope is merged or parked, or the away time is nearly up, look back at how the session was **run**: your monitoring and orchestration, and Isengard and Palantir as tools. Isengard's roles already do retros on the code; leave that to them.

Work from evidence: the log, `.isengard/runs.jsonl` and the quotas before and after. Cover:

- **Time**: where it went, including idle waits, work that could have overlapped, and failures noticed late.
- **Quota**: what this session spent on Claude Code and on what, and runs that were wasted or repeated.
- **Orchestration**: provider choices, reviews that caught something or nothing, decisions or parkings that look wrong in hindsight, and phone questions that were unclear, unnecessary or came too late.
- **Isengard and Palantir**: errors, confusing output, missing commands or information, and every manual workaround.
- **`isengard fix` and `isengard merge`**: how often each ran and how it ended (`fixed`, `check-failed`, `not-fixed`; `merged`, `look-again`, `not-merged`, `asked`), how long they took, whether fixes solved the problem the first time, whether the merger's changes were right, and every time you worked by hand instead and why.
- **What worked** and should be kept.

For each inefficiency, name its cause, its cost (minutes, quota or tickets) and one concrete improvement, saying where it belongs: this skill, Isengard, Palantir, or a project's settings. The retro only proposes: the developer decides what gets changed or filed as an idea.

## 5. Report

Invoke the `wrap-up` skill in report-only mode, then finish with:

- **Needs you**: each item still parked, with its question, your recommendation and whether it was asked on the phone. Put this first.
- **Merged**: each ticket with its pull request link and one line on what changed.
- **Not finished**: tickets still open because time ran out, and where each one stands.
- **You decided from the phone**: each answer and what was done with it.
- **Decided for you**: each decision, why, and how to undo it.
- **Quota**: which provider ran each ticket, what is left on all three, and why Claude Code was used if it was.
- **How fix and merge went**: a line or two for each command with its counts, what it handled well, where it fell short, and what was done by hand and why.
- **What could have gone better**: from the retro, what worked in a line or two, then the improvements, most valuable first, at most five. If it ran smoothly, say so instead of filling the list.
- **Can this session be archived?** The wrap-up verdict.
