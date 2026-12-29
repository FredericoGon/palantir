# 07: Analyze the feature on origin before opening or refreshing its final pull request

**What to build:** Update `engine/src/cli.ts` to accept `isengard finish --skip-analysis` and update its usage text. In `engine/src/adapters/finish.ts` preserve this order:

1. Make today's refusals in today's order, then show today's warnings. Require analysis credentials for configured projects and refuse `--skip-analysis` without configured analysis before doing a publication lookup.
2. Look for an open final pull request so a `gh` lookup failure surfaces before long-running work.
3. Use `adapters/analysis.ts` to analyze the exact commit fetched from `origin/<feature branch>`. Give the adapter the feature branch as the real branch and its base branch as the analysis base. Leave the developer's checkout alone and stream redacted output while analysis runs. Do not start an agent.
4. Fetch both branches again. If the feature branch moved, refuse and tell the developer to rerun `finish`. If only its base branch moved, rerun the ticket and merge checks from step 1 before proceeding. Use the checked remote refs to make those decisions.
5. Open or refresh the final pull request if publication can go ahead. For a refusal exit 1 without opening or editing anything, and give the options of fixing the feature branch or adding tickets, then running `isengard finish` again. For `not-analyzed`, warn and publish the disposition. With `--skip-analysis`, skip steps 3 and 4 and publish that analysis was skipped. Without analysis configured, keep the current path.

In `engine/src/core/final-pull-request.ts` use the public analysis summary and wrap the analysis text in `<!-- isengard:analysis:start -->` and `<!-- isengard:analysis:end -->`. On opening, replace the exact old sentence “Isengard did not check the feature as a whole; rely on CI and a review of the combined diff.” and still ask for a review of the combined diff. On refresh replace the analysis section between its markers while leaving its surrounding text verbatim, alongside the existing ticket-list refresh. With no markers, replace the exact old sentence when present or append the new section at the end. When analysis is absent, keep the legacy text byte-for-byte and leave any existing analysis section alone. Public text may give the safe disposition and the short analyzed SHA for a pass, and must omit commands, output, reasons and values.

Keep `finish` free of claims, run records and leftover branches. Handle Ctrl-C during startup and execution, await cleanup and open or edit nothing after cancellation. Covers stories 10 and 13–16 for the final pull request.

**Blocked by:** 03

**Status:** done

- [x] Existing refusals and warnings precede the publisher lookup, and the lookup succeeds before analysis begins. The script sees the commit on origin even with local changes. Its terminal output is streamed with values redacted.
- [x] Refusal causes exit 1 without creation or refresh. Unreachable analysis warns and permits publication. Feature movement refuses publication, and base movement repeats the required checks. Skip bypasses the analysis and second fetch and is refused when analysis is absent.
- [x] New and refreshed bodies show the appropriate disposition, and a pass names the actual short SHA. Marker replacement, exact-sentence replacement and appending preserve surrounding text. The existing analysis section survives a refresh with analysis disabled.
- [x] Use `engine/test/finish.test.ts` with its fake publisher and a local analysis script. Test quick refusals and a failed lookup before the script, refusal with and without an existing pull request, a different local checkout, each remote ref moving, unavailable analysis, skip and its invalid use, all three refresh layouts and unconfigured text. Interrupt during sandbox startup and during analysis commands and assert no publication, worktree, temporary branch, claim or run record.

## Comments

The second fetch precedes the publication decision for configured analysis, as in the spec. The branch movement refusal can take precedence over a disposition from the analysis of the preceding revision. Credential preflight is required by the spec even on the explicit skip path.

Finish reuses a matching package cache fill when one exists. It runs setup with a cold cache otherwise, since filling the package cache requires a project claim.
