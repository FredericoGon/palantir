# 05: Let Palantír's `plan` action pass a provider

**What to build:** In `server.mjs`, `POST /action` accepts `provider` for the action `plan`, as it does for `run` and `run-ticket`.

- Add a constant beside `PLAN_NEEDS`, such as `PLAN_PROVIDER_NEEDS`, set to `"0.25.0"`: the release this feature ships in (see Comments).
- Today `provider` is refused for any action other than `run` and `run-ticket` ("provider is only for run and run-ticket, as a name"). Allow it for `plan` too, still as a string, and update that message.
- For `plan` with a `provider`, when the project's Isengard is older than `PLAN_PROVIDER_NEEDS`, refuse with status 409 and a message naming the version needed and the installed one, in the form of the other version refusals (`… needs Isengard <version> or newer; <project> has <version>`), with `needs` and `isengardVersion` in the body. A `plan` without `provider` still needs only `PLAN_NEEDS`, so Palantír's Plan button keeps working with an older Isengard.
- Check `provider` against the project's listed providers from `isengard tickets --json`, as the existing block does for `run`: fewer than two listed is refused, and the value must be a listed name or `alternate`.
- `actionArgs` passes `--provider <value>` after `plan <feature>`.
- The `plan` readiness check (`PLAN_RUNNABLE`) stays as it is, before the provider check.
- Add the same constant to `index.html` beside its own `ACTION_NEEDS`, for ticket 06 to decide whether to ask.

An older Palantír sends no provider, and a newer Isengard then starts the plan on the suggestion (ticket 03); nothing is needed here for that.

Covers the server part of stories 6 and 16.

**Blocked by:** 03

**Status:** ready-for-agent

**Size:** small

- [ ] `plan` with a listed provider runs `plan <feature> --provider <name>` detached, and with `alternate` runs `plan <feature> --provider alternate`
- [ ] `plan` with an unlisted provider, or in a project with one listed provider, is refused with status 400 and runs nothing
- [ ] `plan` with a provider on an Isengard older than the new constant is refused with 409 naming the version needed, and `plan` without a provider still works there as before
- [ ] `PLAN_PROVIDER_NEEDS` (or the name chosen) sits beside `PLAN_NEEDS` in `server.mjs`, and the same value is in `index.html`
- [ ] Tests in `test/action.test.mjs` with the fake Isengard, following "a listed provider, or alternate, is passed on as --provider", "a provider not in the project's list is refused" and "plan needs Isengard 0.8.0": `plan` with a provider, with `alternate`, with an unlisted one and with an older version. Update "bad requests are refused" if it relies on the old message

## Comments

- The spec says the version is "the release this ships in", a minor release after the one that brings Codex. Codex ticket 14 releases 0.24.0, which is not out yet, so I set 0.25.0. If the Codex release ends up with another number, ticket 08 corrects the constant before releasing.
