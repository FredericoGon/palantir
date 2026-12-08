---
kind: role-lesson
role: "implementer"
project: "palantir"
ticket: "retros/02"
session: "manual"
started: "2026-12-08T14:45:00.000Z"
---

# The retro marks avoidable failed commands as expected

A retro marked every failed command expected, including a cd into a folder the shell was already in and a shell glob that errored when nothing matched. Only failures the work meant to cause, such as a test written to fail first, are expected; a failure the agent could have avoided is a role lesson, however small. The shared retro text should say so.
