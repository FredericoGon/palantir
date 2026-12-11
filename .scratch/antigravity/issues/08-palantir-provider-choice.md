# 08: Palantír offers the provider choice

**What to build:** Palantír's Run (one ticket) and Run ready tickets offer the same choice as the terminal (spec, "Palantír"), in `server.mjs` and `index.html`:

- Each project in `/state` carries its provider list, read from `.isengard/config.json` (`providers[].name`, primary first), or none.
- A new `GET /quota?project=<name>` runs the project's `isengard quota --json` (ticket 06) and returns it, with a reason when it fails or Isengard is too old.
- When a project lists two or more providers, Run and Run ready tickets open a dialog in place of the browser's `confirm`: the quotas, the tickets it would take, and the suggested split (alternating from the provider the latest ticket in the records did not use, as ticket 07 computes it). For one ticket, the developer picks a provider, the suggestion selected. For Run ready tickets, the choices are "alternate" (the suggested split shown ticket by ticket) or every ticket on one provider. The dialog sends the choice as `provider`.
- `POST /action` accepts `provider` for `run` and `run-ticket`, only as a name in the project's list or `alternate`, refused with 400 otherwise, and passes it to Isengard as `--provider`.
- The server works out the suggested split itself, from the project's run records, by the same rule as `engine/src/choice.ts` (no Isengard command gives it; `installedVersion` and `versionAtLeast` already tell whether the Isengard is new enough). A ticket that would resume after a Question is left out of the dialog and keeps the provider that asked, as in ticket 07.
- On an Isengard older than the release that ships this feature (ticket 09's version, 0.11.0), or with fewer than two providers, the buttons work as today.

This changes ADR 0009's rule that Palantír has no fields that override configured values: the provider is the one thing it asks (ADR 0012).

**Blocked by:** 07

**Status:** ready-for-agent

- [ ] `/state` carries each project's provider list
- [ ] `/quota` returns `isengard quota --json`, or a reason
- [ ] With two providers, Run and Run ready tickets open the dialog with the quotas and the suggested split, and send the choice
- [ ] The suggested split matches ticket 07's rule on the same records (tested), and a ticket resuming after a Question is not offered a choice
- [ ] The server passes `--provider <name>` or `--provider alternate`, and refuses a provider not in the project's list
- [ ] With one provider, or an Isengard older than 0.11.0, the buttons work as today and no `--provider` is passed
- [ ] Checked by eye on `PORT=4399`: the dialog for one ticket and for ready tickets, with known and unknown quotas
- [ ] Covered by tests with the fake Isengard Palantír's tests already use (prior art: `test/action.test.mjs`): the choice is passed on and an unlisted provider is refused; `npm test` passes at the repository root

## Comments

- The spec says the server passes the choice "as `--provider`", which takes one name or `alternate`. So in Palantír, Run ready tickets can't move single tickets as the terminal can; it offers the alternating split or one provider for all. If the reviewer wants per-ticket changes in Palantír too, `--provider` needs a per-ticket form in ticket 07 first.
