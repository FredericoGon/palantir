---
kind: setup-issue
role: "implementer"
project: "retro-trial"
ticket: "trial/02"
session: "27f3f3a9-dc5b-46f3-810e-206d366224f0"
started: "2026-12-08T14:50:02.455Z"
---

# pandoc is not installed in the implementer sandbox

A ticket required generating an HTML file with pandoc, but the binary was absent from PATH and from common install locations. The implementer correctly refused to hand-write the output and marked the ticket ready-for-human. Install pandoc in the sandbox image, or have the setup check that tools named in tickets exist before assigning them.

Command:

```
pandoc README.md -o README.html
```
