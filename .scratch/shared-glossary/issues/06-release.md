# 06: Final check and release

**What to build:** nothing in code. A human tries the whole feature once, then releases the next minor version of Isengard following `docs/releasing.md`. See "Release and Upgrades" in `.scratch/shared-glossary/spec.md`.

- **By hand, with a throwaway project, a made-up glossary and `ISENGARD_HOME` set to a scratch folder:** one real run on a ticket that uses a term the glossary lacks.
- **Release notes:** the `glossary` key, the check for a missing file, and glossary suggestions. No project needs a config change. A project that sets `glossary` needs this version on every machine that runs it.

Covers the release of stories 1 to 9.

**Blocked by:** 01, 03, 04, 05

**Status:** done

- [x] The agent uses the glossary's terms, and the glossary file is unchanged
- [x] The branch, its commits and its pull request text don't hold the glossary's path
- [x] The missing term reaches the lesson inbox as a glossary suggestion, or the retro's reason for not reporting it is noted under `## Comments`
- [x] The release notes name the setting, the check and the suggestions
- [x] The release follows `docs/releasing.md`; the tests and `npm run check` in `engine/` pass on the release commit

## Comments

- A release needs the developer, for npm's two-factor step, so agents never pick this ticket up.
- 2026-12-23, first trial, on Linux with `bwrap` and Antigravity, using Isengard built from `main` after ticket 05: passed.
  - The ticket used everyday words, and the code used the glossary's terms. The agent also followed a line of the glossary that wasn't committed.
  - The glossary file was unchanged, and its path wasn't in the branch, its commits or the pull request text.
  - The missing term reached the lesson inbox twice, once from the implementer and once from the reviewer. Both can be dealt with in one lesson review.
- 2026-12-23, second trial, same setup: one project held the glossary, and two others had only a link in `CLAUDE.md`, a `CONTEXT-MAP.md` and the `glossary` key. Passed.
  - Both projects used the same terms and the same rule, which only the glossary stated. Neither added a glossary of its own.
  - Where the glossary had no term, the two projects chose different names, and no retro suggested adding one.
  - A glossary term reached text meant for customers. A glossary can say which word customers should see.
- Neither trial used Docker. Ticket 02 covers that and no longer blocks the release: the developer decided so on 2026-12-23, and the check waits in #200. The pull requests went to a stand-in for GitHub.
- Released as 0.22.0 on 2026-12-23. The published version installs in an empty project, and `isengard run --dry-run` works there. Only the check on a Mac is left (ticket 02, #200).
