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

**Status:** ready-for-agent

**Size:** small (~100 lines)

- [ ] An engine test covers a pipeline without an implementer, expects `null` estimates, and fails on the old code
- [ ] `test/estimates.test.mjs` passes both normally and with `NODE_OPTIONS=--no-strip-types`, and still checks that `/tickets` passes on the size and estimate of a real-shaped schema 10 listing
- [ ] `engine/README.md` says a ticket estimate also needs an implementer in the pipeline
- [ ] The cause is written under `## Comments`
- [ ] The project's checks pass
