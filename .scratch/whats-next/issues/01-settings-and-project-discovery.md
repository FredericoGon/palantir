# 01: Gate What's next by settings and discover projects for GET /whats-next

**What to build:** Add the `whatsNext` setting and the read-only `GET /whats-next` endpoint in `server.mjs`, backed by a new zero-dependency ESM module `whats-next.mjs`.

In `server.mjs`, parse the optional `whatsNext` field from `palantir.config.json` on each request using `loadConfig()` (honouring `PALANTIR_CONFIG` in tests), just as `allowedAddresses` is parsed:

- `true` turns What's next on.
- Omitted (`undefined`) or `false` leaves it off with no error.
- Any other value leaves it off and produces an actionable error string.

Expose `config.whatsNext` (`boolean`) and `config.whatsNextError` (`string | null`) in `/state` while keeping `allowedAddressesError` and `loadConfig()`'s `"valid JSON object"` wording intact for `test/other-devices.test.mjs`. Leave `palantir.config.example.json` unchanged and valid without these settings.

Add `"/whats-next"` to `readRoutes` in `server.mjs` and route `GET /whats-next` in `handle` whether or not a query string is present, after `requestAccess` runs. That keeps `GET /whats-next` under the same local / `allowedAddresses` / `Origin` check as every other read, returning JSON 403 via `refuseRequest` on refused addresses and working from listed remote addresses. When `whatsNext` is off, return HTTP 404 JSON `{ error: ... }` and run no external commands.

When `whatsNext` is on, coalesce concurrent in-flight requests to `GET /whats-next` so two requests arriving at the same moment share one reading, and clear the in-flight promise once it settles so there is no cache and the next request reads fresh data.

In `whats-next.mjs`, discover eligible projects under `ROOT` (`PROJECTS_DIR` / `projectsDir`) without modifying any repo or running `git fetch`:

- Inspect direct subdirectories of `ROOT` that are Git repositories (where `.git` exists as a directory or file, covering worktrees and submodules).
- Look up the GitHub account signed in to `gh` once per reading (for example `gh api user --jq .login`, under a per-command timeout).
- Include a Git repository when either:
  1. Isengard is installed in it (`node_modules/.bin/isengard` exists), regardless of remote or owner; or
  2. Its `origin` remote (`git remote get-url origin`) points to a `github.com` repository owned by the signed-in `gh` account, comparing owners case-insensitively across both SSH (`git@github.com:Owner/repo.git`, `ssh://git@github.com/Owner/repo.git`) and HTTPS (`https://github.com/Owner/repo.git`, `https://github.com/Owner/repo`) addresses.
- Exclude non-Git folders and all other repositories silently with no warning.
- If `gh` cannot report the signed-in account (not signed in, not installed, failed, or timed out), still include every project with Isengard installed and add a top-level warning explaining that other repositories could not be checked.

Run per-project readers in parallel with bounded concurrency (a few at a time, e.g. 4–6) and a per-command timeout (overridable via an environment variable such as `PALANTIR_WHATS_NEXT_TIMEOUT_MS` for tests) so one failing or hanging project never stops the others. Set `hasGitHubOrigin` to `true` whenever `origin` points to any `github.com` repository (regardless of owner), and `false` otherwise. Return the response envelope `{ scannedAt, warnings, waitingOnMainPage: 0, places, lessons: null, projects }`, where `places` forwards `config.places ?? {}` and each project entry holds `{ name, isengardInstalled, hasGitHubOrigin, waiting: [], unfinished: [], ideas: [], warnings: [], notes: [], truncated: { prs: false, issues: false } }` for later tickets to populate.

**Blocked by:** None (can start immediately)

**Status:** done
**Size:** medium (~350 lines)

- [x] `whatsNext` is re-read from `palantir.config.json` on each request: `true` enables it, omitted or `false` disables it with `whatsNextError: null`, and any other value disables it and sets `config.whatsNextError` in `/state`. Changing `whatsNext` takes effect on the next request without a server restart.
- [x] `GET /whats-next` passes through `requestAccess`: local requests and listed `allowedAddresses` requests succeed when enabled, and unlisted `Host` or disallowed `Origin` requests receive JSON 403. When `whatsNext` is off, `GET /whats-next` returns HTTP 404 JSON and invokes no `git` or `gh` commands.
- [x] Two concurrent `GET /whats-next` requests share a single reading (`gh` and per-project scans run once), while a subsequent request after completion runs a fresh reading with no caching.
- [x] Direct Git subdirectories of `PROJECTS_DIR` are included when Isengard is installed (regardless of owner or remote) or when `origin` is a `github.com` SSH or HTTPS URL owned by the signed-in `gh` user (case-insensitive). Other repos and non-Git folders are omitted silently. When `gh` cannot report the signed-in user, Isengard projects are still returned alongside a top-level warning.
- [x] Projects are read in parallel with bounded concurrency and per-command timeouts; a hanging or failing project records a warning on itself without stopping other projects, and no `git fetch` or repo mutation ever runs.
- [ ] Add HTTP tests in `test/whats-next.test.mjs` using real `server.mjs`, temporary Git repos, fake `gh`, scratch `PROJECTS_DIR` / `PALANTIR_CONFIG` / `ISENGARD_HOME`, and made-up project and account names only; verify all tests pass with `npm test` at the repo root and `npm run check` in `engine/`.

## Comments

Keep What's next server logic in `whats-next.mjs` imported by `server.mjs` so `server.mjs` stays readable and tickets 02–04 can extend clean, focused functions. Ensure `palantir.config.example.json` stays untouched and valid without `whatsNext`.

### Implementation notes

- `whats-next.mjs` exports `parseWhatsNext`, `parseGitHubOrigin`, `runCommand`, `mapWithConcurrency`, `readSignedInGitHubUser`, `whatsNextTimeoutMs`, and `readWhatsNext` (default concurrency `5`, default per-command timeout `15000` ms overridable via `PALANTIR_WHATS_NEXT_TIMEOUT_MS`, with an optional `readProject` hook so tickets 02–03 can plug in per-project readers inside the same bounded-concurrency pool and error boundary).
- On malformed `palantir.config.json`, `loadConfig()` keeps its existing `"valid JSON object"` wording on `config.allowedAddressesError`, `config.whatsNext` is `false`, `config.whatsNextError` is `null` (reserved for invalid `whatsNext` values), and `GET /whats-next` returns HTTP 404 JSON without invoking external commands.
- A missing `origin` remote on an Isengard repository sets `hasGitHubOrigin: false` with no warning; an unexpected `git` failure or timeout records a warning on that project without affecting others.
- `test/whats-next.test.mjs` is added and passes alongside `test/other-devices.test.mjs`, `test/state.test.mjs`, `test/terminal.test.mjs`, and `test/ideas.test.mjs`. The final criterion remains unticked because full `npm test` and `cd engine && npm run check` verification waits for Isengard's check.
