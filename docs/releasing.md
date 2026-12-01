# Releasing Isengard

Isengard is published to npm as `@fredericogon/isengard` from the `engine/` folder. Projects pin an exact version, so a release reaches a project only when that project upgrades.

## Steps

1. Start from an up-to-date `main` with a clean working tree.
2. Pick the version: patch for fixes, minor for new behaviour, major (once past 1.0) for changes that break existing project configs or run records. While below 1.0, breaking changes bump the minor version.
3. In `engine/`, set the version and commit it, then tag:

       npm version <patch|minor|major> --no-git-tag-version
       cd .. && git commit -am "Release Isengard <version>" && git tag isengard-v<version>

4. Publish from `engine/`. `prepublishOnly` runs the typecheck and tests, and `prepack` builds `dist/` first; npm asks for your two-factor code:

       npm publish

5. Push the commit and the tag: `git push origin main --follow-tags`.
6. Check it installs in a scratch folder: `npm install --save-exact @fredericogon/isengard@<version>`, then `npx --no isengard run --dry-run` inside a git repo.

## Rules

- Never commit npm credentials. Log in with `npm login`; the token stays in your user-level `~/.npmrc`, outside this repo.
- Never publish from a branch other than `main`, or with uncommitted changes.
- A published version can't be reused. If a release is broken, publish a fixed patch version and deprecate the broken one with `npm deprecate @fredericogon/isengard@<version> "<reason>"`.
