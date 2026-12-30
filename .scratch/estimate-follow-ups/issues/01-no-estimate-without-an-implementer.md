# 01: No estimate without an implementer, and the estimate test runs on every supported Node

**Type:** bug

**What to fix:** two small leftovers from the reviews of the `run-estimates` feature. A project whose pipeline has no implementer still gets estimates, taken from its old implementer runs. And one of Palantír's own tests fails on Node versions the project supports.

**1. Estimate without an implementer**

- **Reproduce:** in a project with at least five comparable finished pipelines in `.isengard/runs.jsonl`, set `"pipeline": ["reviewer"]` in `.isengard/config.json`. Run `isengard tickets --json` with a ticket that is ready.
- **Expected:** the ticket's `estimate` is `null`, and so is the feature's when no other ticket has one. The history describes pipelines with an implementer, which this project no longer runs.
- **Actual:** the ticket gets a full estimate for the implementer's model, with duration, tokens and rates.
- **Where:** `resolveSubjects` in `engine/src/adapters/ticket-estimates.ts`. It asks `modelForRole` for the implementer's model without checking that `config.pipeline` includes `implementer`.

**2. The test that needs a newer Node**

- **Reproduce:** run `NODE_OPTIONS=--no-strip-types node --test test/estimates.test.mjs` at the repo root. That behaves like Node 18 and 20, which can't run TypeScript files directly.
- **Expected:** every test in the file passes. The root `package.json` supports Node 18 and newer.
- **Actual:** `GET /tickets works end-to-end against real schema 10 output from isengard tickets --json` fails with an assertion error, because the command it runs can't start and `/tickets` falls back to the records.
- **Where:** `ENGINE_CLI` in `test/estimates.test.mjs` points at `engine/src/cli.ts`.
- **The fix, already decided:** have the stub `isengard` print a saved schema 10 listing instead of running the engine. The engine itself needs Node 20, so running it, even built, can't pass on Node 18. Generate the listing from real `isengard tickets --json` output on the test's made-up project, and keep it free of real paths, names and records. The engine's own tests already cover the command.

**Unchanged:** estimates for projects whose pipeline has an implementer, the schema version, the terminal listing, and the supported Node versions.

**Blocked by:** None (can start immediately)

**Status:** done

**Size:** small (~100 lines)

- [x] An engine test covers a pipeline without an implementer, expects `null` estimates, and fails on the old code
- [x] `test/estimates.test.mjs` passes both normally and with `NODE_OPTIONS=--no-strip-types`, and still checks that `/tickets` passes on the size and estimate of a real-shaped schema 10 listing
- [x] `engine/README.md` says a ticket estimate also needs an implementer in the pipeline
- [x] The cause is written under `## Comments`
- [x] The project's checks pass

## Comments

- Subject resolution looked up the implementer's model even when the configured pipeline omitted that role. The lookup matched old implementer pipelines and produced estimates. The regression test returned an estimate before the fix. A real CLI run on the synthetic project now returns `null` for the ready ticket and its feature with `pipeline: ["reviewer"]`.
- The Palantír test stub launched the TypeScript CLI directly. With type stripping disabled, the CLI failed to start and `/tickets` fell back to records. The stub now serves a saved listing captured from `isengard tickets --json` on the same synthetic project. A fresh run with the default pipeline matched the saved listing byte for byte.
- The engine check, root test suite and both modes of `test/estimates.test.mjs` passed.
