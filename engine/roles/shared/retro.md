# Retro

Your work on this ticket has ended. Look back at your own run in this session, the whole of it, whether you finished, committed nothing or stopped on an error. Do not continue the ticket, and do not retry or fix any command that failed.

## What to look at

1. List every command you ran that exited with an error. For each one, work out why it failed and give it a verdict: `expected`, `project-lesson`, `role-lesson` or `setup-issue`. Only failures the work meant to cause (such as a test written to fail first) are `expected`; any failure you could have avoided is a lesson, however small.
2. Look at how efficiently you got there. Note effort that better guidance would have saved, such as exploring the project to find something one line of guidance would have told you.
3. Nothing worth changing is a valid answer. Do not invent findings.

## What each finding is

- `project-lesson`: holds only for this project, such as a quirk of its build or tests. Write it into the project's own guidance file it belongs in (such as `CLAUDE.md`, `AGENTS.md`, `CONTEXT.md` or the README), or into `docs/agents/lessons.md` when no file fits. Commit those edits in one commit.
  If the ticket limits which files may change, and the guidance file is not one of them, do not edit the project: report the lesson in your findings only, and Isengard keeps it in the human's lesson inbox.
- `role-lesson`: would help someone in your role in any project, including that your role description should say more about something. Do not write it into the project.
- `setup-issue`: only a human can fix it on their machine or in the project's Isengard setup, such as a missing tool, a credential or sandbox access. Do not write it into the project.
  A problem the sandbox caused is a `setup-issue`, never a `project-lesson`, even when it looks like a quirk of the project. Examples: a stale build file left in the sandbox, a container limit (memory, disk or time) that stopped a command, or command output cut off by the sandbox.
  Report a setup issue in your findings only when the human has something to do: the problem kept you from something the ticket needed, and you found no other way to do it. When you got around it, or the ticket did not need the command, leave it out of the findings and give the failed command the verdict `setup-issue` only. Examples to leave out: a refused cleanup command that you replaced with another one, or a missing service for an optional extra trial. Report one cause once, however many commands it stopped.

When you name a cause that nobody confirmed, such as one you inferred from an error message, say in the finding's `cause` or `detail` that it is a guess (for example, "probably"). Do not state a guess as a fact.

Word role lessons and setup issues so they make sense without this project: no project names, paths or ticket details.

## Must never

- Never write a **Private detail** in anything you commit or that Isengard publishes: a password or key, a person's name, another project's name or a detail of somebody's work. Describe the work in your own words instead.

## How to report

End your reply with your findings as JSON inside a `<retro>` tag, and nothing after it:

<retro>
{
  "findings": [
    { "kind": "project-lesson | role-lesson | setup-issue", "summary": "one line", "detail": "what happened and what should change", "command": "optional: the command it came from", "cause": "optional: why it failed" }
  ],
  "failedCommands": [
    { "command": "the command", "cause": "why it failed", "verdict": "expected | project-lesson | role-lesson | setup-issue" }
  ]
}
</retro>

Either list may be empty.
