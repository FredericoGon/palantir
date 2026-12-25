# 07: Document the plan's choice of provider

**What to build:** Update `engine/README.md`.

- "Planning": the usage becomes `isengard plan <feature> [--provider <name>|alternate] [--ignore-quota]`. Describe the choice: with two or more providers and a terminal, the question with the quotas and the suggestion selected (Enter accepts, `1` moves the plan to the next provider); `--provider <name>` and `--provider alternate`; without a terminal and without `--provider`, the plan starts on the suggestion and prints the provider and the reason; with one provider, nothing is asked. Say that the planner, its reviewer and their retros stay on the chosen provider, and that a paused or answered plan continues on its provider (a `--provider` given then is not used, and a line says so). Add the refusals: an unlisted name (exit 2); the chosen provider low, not signed in or in use elsewhere, with the reason and any reset time; no provider able to run; and `--ignore-quota`.
- "Providers" and "Reserve providers": the planner's settings are resolved for every listed provider, as ticket 01 built them (and a provider with no default planner model and no setting simply has no planner). The merger and the watch, and no longer the planner, always use the primary. The suggestion includes plans, and plans and tickets take turns together.
- Any other place in the README that says a plan always runs on the primary.
- Mention Palantír's Plan dialog where the README describes the Run dialog, if it does.

Run `npx prettier --write README.md` in `engine/` afterwards (see `docs/agents/lessons.md`).

Covers the documentation the spec asks for.

**Blocked by:** 01, 04, 06

**Status:** done

**Size:** small

- [x] "Planning" gives the new usage, the choice, `--provider`, what happens without a terminal and the refusals
- [x] The provider sections say that the merger and the watch, and not the planner, always use the primary, and that the planner's model can be set for each provider
- [x] No sentence in `engine/README.md` still says the planner always runs on the primary
- [x] `npx prettier --check .` and `npm run check` pass in `engine/`

## Comments

- `engine/README.md` had no separate section describing Palantír's Run dialog; it mentioned Palantír under "Reserve providers" ("Manual choice"), where it now mentions Palantír's Run and Plan dialogs.
