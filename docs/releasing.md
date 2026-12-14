# Releasing Isengard

Isengard is published to npm as `@fredericogon/isengard` from the `engine/` folder. Projects pin an exact version, so a release reaches a project only when that project upgrades.

## Steps

1. Start from an up-to-date `main` with a clean working tree.
2. Pick the version: patch for fixes, minor for new behaviour, major (once past 1.0) for changes that break existing project configs or run records. While below 1.0, breaking changes bump the minor version.
3. In `engine/`, set the version and commit it, then tag:

       npm version <patch|minor|major> --no-git-tag-version
       cd .. && git commit -am "Release Isengard <version>" && git tag -a -m "Isengard <version>" isengard-v<version>

   Before committing, run the engine's tests the way a stricter git setup does, which the publish may run under, and check the exit code:

       GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.bareRepository GIT_CONFIG_VALUE_0=explicit npm test

   A test that fails only here reads a bare repo from its working folder; make it use `--git-dir`.

4. Publish from `engine/`. `prepublishOnly` runs the typecheck and tests, and `prepack` builds `dist/` first:

       npm publish

   Run it in an interactive terminal: without one, npm can't wait for two-factor approval and fails at once with `EOTP`. Don't pipe its output either. npm prints an `Authenticate your account at:` link and waits. Open it in a browser where you're signed in to npm (a phone works too) and complete the two-factor step there; the terminal then finishes the publish. A new version can take a few minutes to show up on the registry.

   If the publish fails with `404 Not Found - PUT`, the npm login has expired: `npm whoami` confirms it, and `npm login` fixes it. Run only one publish or full engine test run at a time, because the extra load makes tests time out.

5. Push the commit and the tag: `git push origin main --follow-tags`. This pushes annotated tags only, which is why step 3 uses `git tag -a`.
6. Check it installs in a scratch folder: `npm install --save-exact @fredericogon/isengard@<version>`, then `npx --no isengard run --dry-run` inside a git repo.

## Rules

- Never commit npm credentials. Log in with `npm login`; the token stays in your user-level `~/.npmrc`, outside this repo.
- Never publish from a branch other than `main`, or with uncommitted changes.
- A published version can't be reused. If a release is broken, publish a fixed patch version and deprecate the broken one with `npm deprecate @fredericogon/isengard@<version> "<reason>"`.
