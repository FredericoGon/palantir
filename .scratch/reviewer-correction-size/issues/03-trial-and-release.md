# 03: Try reviewer correction size on local history and release Isengard

**What to build:** After both implementation tickets are merged, try the estimate on local run history before proposing the Isengard minor release. Build Isengard with `npm run build` in `engine/` and install the build in a local trial project as described in `README.md` under “Install”. Run `npx --no isengard tickets --json` in that project. Run Palantír from the implementation checkout with `PORT=4399 npm start`, with `PROJECTS_DIR` or the Palantír config pointing to the folder containing the trial project. Palantír uses the project’s own `node_modules/.bin/isengard`, so both views use the same build. Compare the ticket card and the Run dialog by eye with the JSON `estimate` and `estimatesByProvider` values. Check a provider with enough history for a correction size and a provider with a rework rate but no correction size. Record only a short, anonymized result here. Keep raw run records and local project details out of the repo.

After the trial, use “When to release” and “Steps” in `docs/releasing.md` to propose the minor release and carry out the approved release. The developer chooses the version and approves the staged package on npm. Palantír can ship before projects upgrade Isengard. A project gains the size after it upgrades and has enough measurable history.

**Blocked by:** 01, 02

**Status:** ready-for-human
**Size:** small (~10 lines)

- [ ] The card and Run dialog agree with `isengard tickets --json`, including whole-line rounding for the provider with a size and rate-only wording for the provider without one. Changing the selected provider updates the two figures together.
- [ ] Opening the ticket list remains responsive on the local history used for the trial. The trial result contains only anonymized observations.
- [ ] After the trial, the developer chooses and approves a minor release through `docs/releasing.md`. The release is staged, approved and published in the documented order.
- [ ] Before setting the version, the release guide’s tests pass with `safe.bareRepository=explicit`. After npm approval, the package installs and passes the documented dry run in a scratch Git repository.
