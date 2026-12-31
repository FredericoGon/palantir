# 03: Try reviewer correction size on local history

**What to build:** After both implementation tickets are merged, try the estimate on local run history. Build Isengard with `npm run build` in `engine/` and install the build in a local trial project as described in `README.md` under “Install”. Run `./node_modules/.bin/isengard tickets --json` in that project. Run Palantír from the implementation checkout with `PORT=4399 npm start`, with `PROJECTS_DIR` or the Palantír config pointing to the folder containing the trial project. Palantír uses the project’s own `node_modules/.bin/isengard`, so both views use the same build.

**Blocked by:** 01, 02

**Status:** done
**Size:** small (~10 lines)

- [x] The card and Run dialog agree with `isengard tickets --json`, including whole-line rounding for the provider with a size and rate-only wording for the provider without one. Changing the selected provider updates the two figures together.
- [x] Opening the ticket list remains responsive on the local history used for the trial. The trial result contains only anonymized observations.

## Comments

Compare the card's `estimate` and the Run dialog's selected `estimatesByProvider` entry by eye. Use a provider with enough history for both figures and a provider with a rate but no size. Record a short, anonymized result here and keep raw run records and local project details out of the repo.

The developer accepted the local-history trial. The card matched the CLI, and switching providers in the Run dialog updated the rate and size together. A fractional size rounded to a whole line, and the provider with an unavailable size showed only the rate. The ticket list felt responsive by eye. Three local requests for the ticket list took 0.93–1.17 seconds.

Once this ticket is merged and the complete feature is on `main`, propose the Isengard minor release under `docs/releasing.md`. The developer chooses the version and approves the staged npm package.
