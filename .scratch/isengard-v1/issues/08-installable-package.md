# 08: Installable package

**What to build:** Isengard can be installed into another project and run from there with the `isengard` command, from a local copy of this repo (until it is published to npm in ticket 10). It has a scoped package name, a build, and Sandcastle as a pinned dependency. Nothing about the developer's projects appears in the package (ADR 0001). Isengard's README section explains installing it, the config file and `isengard run`.

**Blocked by:** 07

**Status:** ready-for-agent

- [ ] Building the package produces an `isengard` command
- [ ] Installing the built package from a local path into a separate temporary project lets `isengard run --dry-run` work there
- [ ] It works in a project that isn't a JavaScript project, needing only Node
- [ ] Sandcastle is a pinned dependency
- [ ] The package contains no project names, paths or account details
- [ ] The README explains installing, the config file and `isengard run`
