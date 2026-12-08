# 10: Publish to npm

**What to build:** Isengard is published to npm under a scoped name, so projects can pin a version. Needs a human: an npm account, the scope, and the first publish.

**Blocked by:** 08

**Status:** done

- [x] An npm account and scope exist for the package
- [x] The first version is published and installs in a fresh project
- [x] The steps for releasing a new version are written down in the repo
- [x] No credentials are committed

## Comments

**Paused on 2026-12-01 until the maintainer is back (about a week).** Everything except the publish itself is done and merged (PR #11): MIT license, npm metadata with version 0.1.0, the npm README, and the release steps in `docs/releasing.md`. `npm pack --dry-run` gives 12 files, 9.8 kB; the typecheck and 58 tests pass.

To resume:

1. Create the npm account with the username `fredericogon` (that is the `@fredericogon` scope), with two-factor authentication for authorization and writes.
2. Log in on the machine that will publish: `npm login`.
3. Check `npm whoami` prints `fredericogon`, then from an up-to-date `main` with a clean tree, in `engine/`: `npm publish` (it runs the typecheck and tests, builds, and asks for the 2FA code).
4. Check it installs in a scratch folder, tag the release (`isengard-v0.1.0`), tick the remaining criteria and set this ticket to done.

Tickets 11 and 12 (the migrations) start after this.


**Done on 2026-12-08.** Published `@fredericogon/isengard@0.1.0` from `main` and tagged it `isengard-v0.1.0`. It installs with `npm install --save-exact @fredericogon/isengard@0.1.0` in a fresh project. The first publish took a few minutes to show up on the registry.

npm now confirms a publish in the browser: `npm publish` prints a link, and the two-factor step happens on that page. You can open the link on any device where you're signed in to npm, including a phone. `docs/releasing.md` describes this.

During the publish npm warned that `"bin[isengard]" script name dist/cli.js was invalid and removed`. The warning is misleading: npm only rewrote `./dist/cli.js` to `dist/cli.js` and kept the command. `engine/package.json` now uses `dist/cli.js`, so future releases don't print it.
