# 04: Name the merger's provider with `isengard merge --provider`

**What to build:** `isengard merge <ticket> --provider <name>` names the provider the merger runs on. Change `engine/src/cli.ts` and `engine/src/merge.ts`.

Command line (`parseMergeArgs` and `mergeCommand` in `cli.ts`):

- The usage becomes `isengard merge <feature>/<NN | plan> [--checked] [--head <sha>] [--provider <name>] [--ignore-quota]`, in `mergeCommand` and in the general usage text at the end of `cli.ts`.
- `--provider` takes one value, read with `requireOptionValue` as `--head` is; a missing value is a usage error (exit 2).
- Pass it to `merge()` as a new `provider` field of `MergeOptions`.
- The `merge` branch of the command dispatch exits with code 2 for a `ChoiceError` (from `engine/src/choice.ts`) and 1 for other errors, as the `plan` branch does.

In `merge()`:

- An unlisted name is refused before the claim and before anything starts, whether or not the merge would need an agent, with a `ChoiceError` in the form `run()` and `plan()` use: `Unknown provider "<name>". Use one of: <list>.` (`alternate` is not a listed name, so it is refused too.)
- In `mergerProvider`, step 2 of ticket 02's order: a merger that asked a Question keeps its provider (step 1), and then logs one line saying `--provider` was not used and naming the provider it continues on, for example `Ignoring --provider codex: continuing the merger on claude-code.`; otherwise the named provider is taken.
- A named provider is never replaced. If it can't run (not signed in, held, low for the merger's model, or with no merger model), the merge is refused up front, or ends `not-merged` when the merger was needed only after a failed check (ticket 03), with the reason and the reset time when known. `--ignore-quota` starts it on a named provider that is only low.
- The line before the merger starts says the provider was named, for example `The merger runs on codex, as --provider names.`
- A merge that needs no agent ignores a listed `--provider`: it reads no quota and checks no provider, and prints no line about it.
- With one listed provider, naming it works as without the flag.

Covers story 4, and the `--provider` parts of stories 6 and 7.

**Blocked by:** 03

**Status:** done

- [x] `isengard merge <ticket> --provider <name>` runs a needed merger on that listed provider, including a reserve one, with the line
- [x] An unlisted name is refused with exit code 2 before the claim or any record, also for a merge that would need no agent
- [x] A named provider that is low, not signed in or held is refused (or ends `not-merged` after a failed check) with the reason, never replaced; `--ignore-quota` starts it when it is only low
- [x] A resumed merger Question keeps its provider, and a line says `--provider` was not used
- [x] A merge that needs no agent reads no quota with `--provider` given
- [x] Tests through `merge()` in `engine/test/merge.test.ts` (a fake agent, a fake quota reader): a named one, a named reserve one, an unlisted name (through the code path the CLI uses, for exit code 2), a named one that is low, with and without `--ignore-quota`, a named one after a failed check, a resumed Question with `--provider`, and a merge with no agent with `--provider`. Parse tests for `--provider` wherever the existing `isengard merge` command-line tests live

## Comments

- The spec names only `--provider <name>`, not `alternate`. Since the merger already takes the order by default, I treat `alternate` as an unlisted name; the reviewer may prefer to accept it as "the default".
- `--provider` is checked against the list right after the ticket is found and before the claim. A missing ticket is still reported first, with exit code 1.
- A named provider is checked for sign-in, the Codex hold and a merger model before its line is logged. Its quota is checked afterwards at the usual place (`checkMergerQuota`), so a low named provider's refusal follows the line `The merger runs on <p>, as --provider names.`
- The `Ignoring --provider ...` line is logged whenever a resumed merger is given `--provider`, even with one listed provider. The CLI's usage text changed; `engine/README.md` is left to ticket 05.
- `parseMergeArgs` now collects `--head` and `--provider` in a map, as `parseChatArgs` does, to stay under the complexity limit.
