# Releasing Isengard

Isengard is published to npm as `@fredericogon/isengard` from the `engine/` folder. Projects pin an exact version, so a release reaches a project only when that project upgrades.

Merging a pull request never releases anything. A release starts when an `isengard-v*` tag is pushed: `.github/workflows/release-isengard.yml` tests the package and uploads it to npm as a **staged** version, which nobody can install until the developer approves it.

## When to release

| What is merged | Release | Version |
|---|---|---|
| A whole feature: its last ticket is merged and tried | Now | Minor |
| Some of a feature's tickets | Wait for the rest | None |
| A fix for a bug that breaks runs, loses work or exposes something private | Now | Patch |
| Small fixes and role lessons | With the next release, or once there are 5, or once the oldest is a week old | Patch, or minor if behaviour is new |
| Only docs, tests or Palantír | Never | None |

- An urgent fix can go out while a feature is half merged, but only if the unfinished part changes nothing for users.
- While below 1.0, a change that breaks existing project configs or run records bumps the minor version. Past 1.0, it bumps the major version.
- When a merge meets one of these rules, an agent proposes the release: what goes out, and which version. **The developer decides.** Their yes covers the version commit, the tag, pushing both, and publishing the release notes. The approval on npm is always theirs.

## Steps

1. Start from an up-to-date `main` with a clean working tree.
2. In `engine/`, run the tests the way a stricter git setup does, and check the exit code:

       GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.bareRepository GIT_CONFIG_VALUE_0=explicit npm test

   A test that fails only here reads a bare repo from its working folder; make it use `--git-dir`. Run this on a machine with `bwrap`: the sandbox tests skip themselves without it, as they may on GitHub.

3. Set the version, commit it, then tag:

       npm version <patch|minor|major> --no-git-tag-version
       cd .. && git commit -am "Release Isengard <version>" && git tag -a -m "Isengard <version>" isengard-v<version>

4. Push the commit and the tag: `git push origin main --follow-tags`. This pushes annotated tags only, which is why step 3 uses `git tag -a`. If the version commit goes through a pull request instead, tag the merged commit on `main` and push the tag.
5. Wait for the **Release Isengard** workflow. It stops if the tag doesn't match `engine/package.json` or its commit isn't on `main`.
6. Get the developer's approval through a link, so that they don't have to look for it on npmjs.com:
   1. Check `npm whoami`. If it fails, start `npm login` and give the developer its link too.
   2. Take the stage id and the shasum from the workflow's `stage` job. `npm stage view <stage-id>` must show the same shasum.
   3. Wait until `npm stage view <stage-id> --json` no longer gives the status `validating`. npm checks each staged version by itself first, usually for a few minutes, and refuses an approval meanwhile (`E409`).
   4. Run `npm stage approve <stage-id>` in an interactive terminal. It prints an `Authenticate your account at:` link and waits. Give the developer that link and say which version it approves. The two-factor step is always theirs.

   A developer who has `npm-phone` gets all of this on their phone from one command, which signs in, waits, compares the shasum and sends the link: `npm-phone approve @fredericogon/isengard@<version> --stage-id <stage-id> --shasum <shasum>`.

   If it gives no link, use the backup, [publishing from a terminal](#publishing-from-a-terminal). The developer can also approve on npmjs.com, under **Staged Packages** in their account settings (not on the package's page).
7. Check it installs in a scratch folder: `npm install --save-exact @fredericogon/isengard@<version>`, then `npx --no isengard run --dry-run` inside a git repo. A new version can take a few minutes to show up on the registry.
8. Publish the release notes, which the workflow left as a draft: `gh release edit isengard-v<version> --draft=false`.

## When something fails

- **A temporary problem**, such as the network: run the failed jobs of the same workflow again.
- **The `stage` job fails with `E401`** ("your authentication token seems to be invalid"): npm refused the connection to GitHub, whatever the message says. Compare every field with [Setting up npm](#setting-up-npm), capital letters included, then run the failed job again with the same tag.
- **The code or the workflow needs a fix**: fix it on `main` and release the next patch number. Never move or reuse a pushed tag; a skipped number does no harm. If the bad version is already staged, reject it on npm, and delete its draft notes.
- **A published version is broken**: publish a fixed patch version and deprecate the broken one with `npm deprecate @fredericogon/isengard@<version> "<reason>"`. A published version can't be reused.

## Publishing from a terminal

The backup, for when GitHub, the workflow or the approval link can't be used. Do steps 1 to 4, unless the tag is already pushed. If the workflow staged the version, reject it first with `npm stage reject <stage-id>`, then in `engine/`:

    npm publish

`prepublishOnly` runs the typecheck and tests, and `prepack` builds `dist/` first.

Run it in an interactive terminal: without one, npm can't wait for two-factor approval and fails at once with `EOTP`. Don't pipe its output either. npm prints an `Authenticate your account at:` link and waits. Open it in a browser where you're signed in to npm (a phone works too) and complete the two-factor step there; the terminal then finishes the publish.

If the publish fails with `404 Not Found - PUT`, the npm login has expired: `npm whoami` confirms it, and `npm login` fixes it. Run only one publish or full engine test run at a time, because the extra load makes tests time out.

## Setting up npm

Done once by the developer, just before a release: npm drops a new connection if nothing is published through it within two days.

1. On npmjs.com, open the package's settings and add a trusted publisher for GitHub Actions: user `FredericoGon`, repository `palantir`, workflow `release-isengard.yml`, no environment. Allow only `npm stage publish`. Capital letters must match exactly, and phone keyboards like to add one. npm doesn't check the fields when you save: it shows **Pending validation** until the first upload works.
2. Under **Publishing access**, choose **Require two-factor authentication and disallow tokens**. The workflow and `npm publish` with two-factor keep working.

The connection names the workflow's file, so renaming that file breaks it. If npm doesn't let you edit a field, delete the connection and add a new one.

## Rules

- Never commit npm credentials or store them in GitHub. The workflow needs none. For approving and for the backup, log in with `npm login`; the token stays in your user-level `~/.npmrc`, outside this repo.
- Never publish from a branch other than `main`, or with uncommitted changes.
- In the workflow, pin each action to a full commit hash, and keep the project's dependencies out of the jobs that can publish or write.
