# 11: `isengard fix --list` shows what would be sent

**What to build:** `isengard fix <ticket> --list [--json]`, which shows which comments a fix would send, which it would skip and why, and whether a fix without a note would be refused, without spending anything. Palantír's dialog (ticket 15) reads its JSON. See the spec's "The command" (`--list`, the JSON object) and "Refusals".

- `--list` is read-only: it takes no claim, starts no session, writes no record, checks no quota and doesn't create or move the local branch.
- It uses the same reading (ticket 09) and choosing (ticket 07) as the fix, with the same handled ids, so the list is exactly what a fix would send.
- `--list --json` prints one object, as in the spec:

```json
{
  "schemaVersion": 1,
  "ticket": "example/01-first",
  "pullRequest": { "number": 12, "url": "https://github.com/…/pull/12" },
  "account": "octocat",
  "comments": [
    { "id": "PRRC_…", "kind": "thread", "path": "src/a.ts", "line": 10, "outdated": false, "author": "octocat", "body": "…", "url": "…" }
  ],
  "skipped": [
    { "id": "IC_…", "kind": "comment", "author": "someone", "body": "…", "url": "…", "reason": "other-author" }
  ],
  "checkFailing": false,
  "refusal": null
}
```

- `kind` is `thread`, `review` or `comment`; skip reasons are `other-author`, `isengard`, `resolved` and `handled`. `checkFailing` says whether the failing check output will be sent.
- `refusal` holds the reason a fix without a note would be refused, or `null`. The refusal a note would lift is given as `"nothing-to-fix"`; any other refusal is its message.
- The text form shows the same facts: each comment to send with its label, kind, place and author; each skipped one with its reason; whether the check output goes; and the refusal.
- `--list` with `--note`, `--note-file` or `--ignore-quota` is refused as a usage error.
- The usage text and `engine/README.md` describe `--list` and the JSON object, with its schema version.

Covers story 6.

**Blocked by:** 10

**Status:** done

- [x] `isengard fix <ticket> --list` prints the comments to send, the skipped ones with their reasons, whether the check output goes, and any refusal
- [x] `--list --json` prints the object above, with `schemaVersion: 1`, and `"nothing-to-fix"` as the refusal a note would lift
- [x] `--list` takes no claim, writes no record or live status, checks no quota, starts no agent and leaves the local branch as it was, also while another session holds the claim
- [x] The comments listed are exactly those the fix sends next, with the same labels
- [x] Tests in `engine/test/fix.test.ts` cover the text and JSON forms, each skip reason, `checkFailing`, the `nothing-to-fix` refusal, another refusal given as its message, a claim held by another session, and no record written

## Comments

- Decision: when there is no list to show (refusals 1 and 3: no such ticket, a plan, a kept branch, no open pull request; or the comments can't be read), `--list` exits non-zero with the message and prints no JSON; Palantír shows that message in place of the list. Every other refusal (an open Question, rules 4 and 5, nothing to fix, no fixer model for the provider) goes in `refusal` with exit code 0. The spec's JSON has a non-null `pullRequest`, which these cases can't fill.
- Decision: `--list` fetches from origin, which updates only remote-tracking refs, so that rules 3 and 4 are judged against origin as the fix would; it doesn't create or fast-forward the local branch.
- Decision: the quota part of rule 7 is never in `refusal`, as `--list` checks no quota; the missing fixer model is.
- Decision: handled comments of an open thread that a fix leaves alone are listed under `skipped` with reason `handled` (author is the signed-in account), so every comment the reading saw appears either in `comments` or in `skipped`.
- Decision: a skipped thread comment also carries `path` and `line` (an addition to the spec's example, which shows a plain comment).
- Not checked against real `gh` output: `--list` uses the same reader as the fix, tested with the fake publisher (run on real pull requests in review).
- Found in review: `refusal` also gives the reason an Antigravity provider can't run, as the fix would. The text form replaces control and text-direction characters, since comments are other people's text. The fix and `--list` share one function that reads and chooses the comments.
