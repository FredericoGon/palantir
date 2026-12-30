# 11: Try pre-run estimates on real records

**What to build:** Do the developer's by-eye trial before release. Build the candidate with `npm run build` in `engine/` and open Palantír against this project's real `.isengard/runs.jsonl`. Compare open ticket cards and a feature summary across models with the same project's `isengard tickets --json`. After one or two planned features, inspect that the Planner writes `Size: <label> (~<N> lines)` cleanly. Record trial findings without copying private records.

**Blocked by:** 10

**Status:** ready-for-human

- [ ] The real-data trial confirms that ticket cards and a feature summary show the ranges and units reported by the CLI across models.
- [ ] Cards and summaries display cleanly for a providerless ticket, a partial feature total and an older Isengard project. Use the covered fixture cases for any of these combinations missing from the real project.
- [ ] The trial plans emit the requested size format on tickets the Planner can size.

## Comments

Once the feature is merged and tried, propose its minor release under `docs/releasing.md`. The release carries record schema 12 and ticket-list schema 10 together. Include the upgrade and estimate availability in the release notes, and follow the strict Git test run, maintainer approvals and exact-version install and dry-run smoke test in the release guide.
