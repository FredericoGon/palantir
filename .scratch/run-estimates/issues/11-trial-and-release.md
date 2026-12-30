# 11: Try pre-run estimates on real records before the minor release

**What to build:** Do the developer's by-eye trial before release. Build the candidate with `npm run build` in `engine/` and open Palantír against this project's real `.isengard/runs.jsonl`. Compare open ticket cards and a feature summary across models with the same project's `isengard tickets --json`, including a providerless ticket, a partial feature total and an older Isengard project. After one or two planned features, inspect that the Planner writes `Size: <label> (~<N> lines)` cleanly. Record trial findings without copying private records. After the whole feature has been merged and tried, follow `docs/releasing.md` for the next Isengard minor release, including maintainer approval. Projects can upgrade their pinned Isengard version independently, and existing records need no migration.

**Blocked by:** 10

**Status:** ready-for-human

- [ ] The real-data trial confirms card and feature estimates across models, partial coverage and omission where expected. The trial plans emit the requested size format.
- [ ] The approved minor release makes record schema 12 and ticket-list schema 10 available together, and the release notes explain how to upgrade and when estimates appear.
- [ ] Before publishing, complete the release checks in `docs/releasing.md`, including the strict Git engine test run. After npm approval, complete the exact-version install and dry-run smoke test.
