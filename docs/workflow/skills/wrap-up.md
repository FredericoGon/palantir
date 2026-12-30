# Wrap up

> Reference copy, for reading only. Its scripts and paths are not in this repo.

**When it runs:** Check whether a session can be archived with nothing lost. Use when the user asks if everything is safe, clean or finished, if any ideas or loose ends are pending, or if they can archive or start a new session. Offer it yourself, as your closing question, once everything the session set out to do is done.

Answer one question: **if this session disappeared now, would anything be lost or left half-done?** Verify each point with a command or by rereading the conversation, since work reported as done earlier may not be.

**Report-only mode** (when another skill asks for it, or the user is away): do every check, change nothing, and list what you would do. Step 0 then only lists what is missing, without asking.

## 0. Is it time?

Before any check, clean-up or retro, compare what this session set out to do with where it stands, from the conversation, the task list and a quick look at its open pull requests and running tasks. **Unfinished** means work that belongs to this session and could go on here now: a step not done, a fix not tested, an agent still running, a pull request waiting for review or merge, a question the developer hasn't answered. New ideas and leftovers to tidy are not unfinished work; steps 2 and 3 handle them.

- **Something is unfinished**: stop here. List each item in one line with what it still needs, say which you would do first, and ask whether to finish them or wrap up anyway. Do nothing else until the developer answers. If they wrap up anyway, those items are loose ends for step 2.
- **Nothing is unfinished**: say so in one line and go on.

## 1. Check the work

For every repo this session touched:

- **Git**: `git fetch`, then uncommitted and untracked files, stashes, commits not on the remote, and whether the local base matches `origin`.
- **Pull requests**: open ones from this session, their checks and unanswered comments.
- **Tickets**: every ticket of the feature is `done` or `wontfix` on the base branch, the spec's status is right, and follow-ups its pull requests mentioned are recorded. With Isengard, also open Questions and paused tickets (`isengard tickets`).
- **Leftovers**: merged branches, worktrees, temporary files. Other sessions share these repos, so count only what this session made; mention the rest without touching it.
- **Still running**: background tasks, servers, watches, scheduled tasks and linked sessions that this session started.

## 2. Sweep the conversation

Go through it from the start, including any summary of earlier parts, and collect:

- ideas mentioned and not acted on;
- questions, from either side, never answered;
- things promised, postponed or skipped, and checks that never ran;
- decisions and lessons that exist only in the chat.

Give each a home: an idea becomes a GitHub issue labelled `idea` (search existing issues first), unfinished work a ticket, a decision an ADR or `CONTEXT.md`, and a lasting fact about the user or project a memory. Correct any memory this session made untrue. The sweep is complete when every item has a home or the user has dropped it.

## 3. Clean up

Do the safe part without asking: remove this session's merged branches, clean worktrees and temporary files, fast-forward the local base, stop processes it started, and fix memories.

Ask first, in one list, before creating issues (show each title and text, free of names and work details in public repos), committing or pushing leftover changes, or deleting anything unmerged, untracked or made by someone else.

## 4. Retro

Invoke the `retro` skill for this session, once per session: on a later wrap-up, cover only what happened since. It writes only to its own inbox, so it also runs in report-only mode.

## 5. Back up

Once the retro has saved its lessons, back up the developer's skills, lessons and rules:

```bash
python3 <backup script> "<what changed, in a few words>"
```

It checks the changes for secrets, then commits and pushes them to a private repo. The developer approved this upload for every wrap-up, so run it without asking; the approval covers only this script and this repo. In report-only mode, skip it and say whether changes are waiting.

- **Possible secret** (exit code 3): nothing was uploaded. Tell the developer the file and line, without the value, and let them decide. Leave the check as it is.
- **Failed**: say why in the verdict. The files are still safe on this computer.

## 6. Verdict

Start with one of these:

- **Safe to archive**: nothing would be lost.
- **Not yet**: what is missing, and who has to act on each item.

Then list what you cleaned, where each loose end now lives, whether the backup went through, and anything you couldn't check. If something is left to continue, add a prompt of two or three lines to paste into the next session. End with the retro's report; a waiting lesson is already saved, so it never makes the verdict "Not yet". Archive only once the user says yes.
