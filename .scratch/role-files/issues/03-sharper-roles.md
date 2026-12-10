# 03: The roles take in the waiting lessons, and the reviewer checks the real thing

**What to build:** Add to the role files, each in the section it belongs to (spec, "Rewriting the roles"):

- Implementer: list a folder before using a glob in it; give commands absolute paths or a subshell, never a bare `cd` that a later call repeats; put multi-line or quote-heavy snippets in a script file instead of a one-liner.
- Reviewer, `## Steps`: re-run a failing test several times before deciding it is flaky, and ask whether the flake is real behaviour; run the changed behaviour once against real data or real output where it can, not only the tests; check each assumption the change makes about the outside world (package names, paths, another tool's output, browser or sandbox limits) against the real thing; under `## Comments`, say exactly what a human must look at.
- Shared retro text: only failures the work meant to cause (such as a test written to fail first) are `expected`; any failure the agent could have avoided is a lesson, however small.

Keep each instruction one short bullet, with no repetition between sections.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] The implementer has the three shell instructions
- [ ] The reviewer has the four checks in `## Steps`
- [ ] The retro text says which failures are expected
- [ ] The role files still pass the shape check
