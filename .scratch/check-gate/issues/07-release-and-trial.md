# 07: Release Isengard 0.15.0 and try the check

**What to build:** Isengard 0.15.0 is published to npm with the `check` key, the fix-up and the `check-failed` outcome, following `docs/releasing.md`, and a trial shows the gate working. See the spec's "Rollout". Needs a human: publishing asks for the developer's two-factor approval, and the trial needs real agent runs and a look at Palantír.

In the spec's order:

1. Release as 0.15.0, with the developer's 2FA.
2. Trial in a throwaway project with a `check` (and `ISENGARD_HOME` set to a scratch folder): one ticket whose check fails first and passes after the fix-up, and one whose check still fails, to see the draft pull request and the `check-failed` chip in Palantír.

**Blocked by:** 01, 02, 03, 04, 05, 06

**Status:** done

- [x] The version is 0.15.0, and the release follows `docs/releasing.md`: published, tagged `isengard-v0.15.0`, and installs in a fresh project
- [x] In the trial, the first ticket's check failed, the fix-up resumed the last role, the second check passed and a normal pull request opened; its ticket record has `check.outcome: "fixed"` and two attempts
- [x] The second ticket ended `check-failed` with a draft pull request that names the failing commands and holds none of their output
- [x] Palantír shows that ticket's `check-failed` chip with the link, and the markers on both tickets
- [x] The engine README covers everything in the spec's "Documentation" decision for the engine

## Comments

- The spec lists the release before the trial, and this ticket keeps that order. Earlier releases (Antigravity, 0.11.0) ran their trial on this repository's `engine/` build before publishing, which catches problems before a version is spent; the developer may prefer that order here.
- Released 0.15.0 (tag `isengard-v0.15.0`) after the engine tests passed under the stricter git setting. The trial ran on the published package installed in a fresh project, with claude-code on haiku and a stub `gh`:
  - Ticket 1: the check failed, the fix-up resumed the implementer's session (`start: resumed`, `checkFixUp: true`), the second check passed and a normal pull request opened; the record has `check.outcome: "fixed"` and two attempts.
  - Ticket 2: the check still failed after the fix-up; the ticket ended `check-failed` with a draft pull request that names the failing command. The command's output is in the local record only, not in the pull request body.
  - Palantír showed the `check-failed` chip with the draft pull request link on ticket 2, and the fixed and failed markers on the two tickets, with no command output on the page.
