import { describe, expect, it } from "vitest";
import {
  featureBranchFor,
  featureBranchProblem,
  featureOfBranch,
  featureOfTicketId,
  featureOverviewHeader,
  isReadyToFinish,
  missingFeatureBranchRefusal,
  notCheckedOutRefusal,
  notOnFeatureBranchRefusal,
  notOnOriginRefusal,
  openForFinish,
  readyToFinishMessage,
  watchFeatureRefusal,
  watchSettingRefusal,
  wrongPullRequestBaseRefusal,
} from "../src/core/feature-branch.ts";

const TICKETS = "sandcastle/{feature}/{name}";

describe("featureOfBranch", () => {
  it("gives the feature of a branch that matches the pattern", () => {
    expect(featureOfBranch("feature/{feature}", "feature/csv-export")).toBe("csv-export");
    expect(featureOfBranch("f-{feature}-work", "f-csv-work")).toBe("csv");
  });

  it("gives nothing for a branch that doesn't match, or whose feature would hold a slash", () => {
    expect(featureOfBranch("feature/{feature}", "main")).toBeUndefined();
    expect(featureOfBranch("feature/{feature}", "feature/")).toBeUndefined();
    expect(featureOfBranch("feature/{feature}", "feature/a/b")).toBeUndefined();
    expect(featureOfBranch("feature/{feature}", "")).toBeUndefined();
  });

  it("is the reverse of featureBranchFor", () => {
    expect(featureBranchFor("feature/{feature}", "csv-export")).toBe("feature/csv-export");
    expect(featureOfBranch("feature/{feature}", featureBranchFor("feature/{feature}", "x"))).toBe(
      "x",
    );
  });
});

describe("featureOfTicketId", () => {
  it("reads the feature from a ticket or plan id, and ignores anything else", () => {
    expect(featureOfTicketId("csv/01")).toBe("csv");
    expect(featureOfTicketId(" csv/plan ")).toBe("csv");
    expect(featureOfTicketId("csv")).toBeUndefined();
    expect(featureOfTicketId("a/b/c")).toBeUndefined();
    expect(featureOfTicketId("../01")).toBeUndefined();
    expect(featureOfTicketId("./01")).toBeUndefined();
    expect(featureOfTicketId("")).toBeUndefined();
  });
});

describe("featureBranchProblem", () => {
  it("accepts feature/{feature} with the default branch pattern", () => {
    expect(featureBranchProblem("feature/{feature}", "main", TICKETS)).toBeUndefined();
    expect(featureBranchProblem("{feature}-work", "main", TICKETS)).toBeUndefined();
  });

  it("refuses a pattern without {feature} or with it twice", () => {
    expect(featureBranchProblem("feature/csv", "main", TICKETS)).toMatch(
      /\{feature\} exactly once.*0 times/,
    );
    expect(featureBranchProblem("{feature}/{feature}", "main", TICKETS)).toMatch(
      /exactly once.*2 times/,
    );
  });

  it("refuses a pattern whose branches clash with the ticket and plan branches as folders", () => {
    expect(featureBranchProblem("sandcastle/{feature}", "main", TICKETS)).toMatch(
      /sandcastle\/csv-export, which Git can't hold next to the ticket and plan branches .*sandcastle\/csv-export\/01-first/,
    );
    expect(featureBranchProblem("sandcastle/{feature}/plan/x", "main", TICKETS)).toMatch(
      /folder of the other/,
    );
  });

  it("refuses a pattern whose branches clash with the base branch as folders", () => {
    expect(featureBranchProblem("main/{feature}", "main", TICKETS)).toMatch(
      /next to the base branch main/,
    );
    expect(featureBranchProblem("{feature}/x", "main", TICKETS)).toMatch(
      /main\/x, which Git can't hold next to the base branch main/,
    );
    expect(featureBranchProblem("release/{feature}", "release/2", TICKETS)).toMatch(
      /also matches the base branch/,
    );
    expect(featureBranchProblem("rel{feature}", "release/2", TICKETS)).toMatch(
      /release, which Git can't hold next to the base branch/,
    );
  });

  it("refuses a pattern that also matches the base branch or a ticket branch", () => {
    expect(featureBranchProblem("{feature}", "main", TICKETS)).toMatch(
      /also matches the base branch main/,
    );
    expect(featureBranchProblem("{feature}", "dev/main", "{feature}")).toMatch(
      /also matches ticket and plan branches such as csv-export/,
    );
    expect(featureBranchProblem("t-{feature}", "main", "t-{feature}-{name}")).toMatch(
      /also matches ticket and plan branches/,
    );
  });
});

describe("refusals", () => {
  it("not on a feature branch: how to check one out and how to create one, in 300 characters", () => {
    const message = notOnFeatureBranchRefusal("feature/{feature}", "main", "main");
    expect(message).toContain(
      "No feature branch is checked out: main doesn't match feature/{feature}",
    );
    expect(message).toContain("git switch feature/<feature>");
    expect(message).toContain("git switch -c feature/<feature> --no-track origin/main");
    expect(message).toContain("git push -u origin feature/<feature>");
    expect(message.length).toBeLessThanOrEqual(300);
    const long = notOnFeatureBranchRefusal(
      "features/{feature}",
      "release/2026-12",
      "release/2026-12",
    );
    expect(long.length).toBeLessThanOrEqual(300);
    expect(notOnFeatureBranchRefusal("feature/{feature}", "", "main")).toContain(
      "a detached HEAD doesn't match",
    );
  });

  it("a missing branch: the commands that create and push it", () => {
    const message = missingFeatureBranchRefusal("csv-export", "feature/csv-export", "main");
    expect(message).toContain("git switch -c feature/csv-export --no-track origin/main");
    expect(message).toContain("git push -u origin feature/csv-export");
  });

  it("a branch not checked out here: git switch, or the worktree that has it", () => {
    expect(notCheckedOutRefusal("x", "feature/x", undefined)).toContain("git switch feature/x");
    const there = notCheckedOutRefusal("x", "feature/x", "/tmp/shop-x");
    expect(there).toContain("/tmp/shop-x");
    expect(there).not.toContain("git switch");
  });

  it("a branch origin lacks: the push command", () => {
    expect(notOnOriginRefusal("feature/x")).toContain("git push -u origin feature/x");
  });

  it("a pull request targeting the wrong branch: names the PR, both branches and GitHub", () => {
    const message = wrongPullRequestBaseRefusal(
      { number: 12, url: "https://example.test/pull/12" },
      "main",
      "feature/csv",
    );
    expect(message).toContain("#12");
    expect(message).toContain("https://example.test/pull/12");
    expect(message).toContain("main");
    expect(message).toContain("feature/csv");
    expect(message).toMatch(/change .*base .*GitHub/i);
    expect(
      wrongPullRequestBaseRefusal(
        { number: 12, url: "https://example.test/pull/12" },
        undefined,
        "feature/csv",
      ),
    ).toContain("unknown branch");
  });

  it("settings that lost the watch's feature branch: names the setting and how to go back", () => {
    const message = watchSettingRefusal("feature/csv");
    expect(message).toContain('"featureBranch"');
    expect(message).toContain("git switch feature/csv");
  });

  it("another feature while a watch holds the project: names both branches", () => {
    const message = watchFeatureRefusal("feature/csv", "other", "feature/other");
    expect(message).toContain("feature/csv");
    expect(message).toContain("feature/other");
    expect(message).toContain("other");
  });
});

describe("ready to finish and overview messages", () => {
  it("isReadyToFinish requires at least one done ticket and no open tickets", () => {
    expect(isReadyToFinish([{ status: "done" }])).toBe(true);
    expect(isReadyToFinish([{ status: "done" }, { status: "wontfix" }])).toBe(true);
    expect(isReadyToFinish([])).toBe(false);
    expect(isReadyToFinish([{ status: "wontfix" }])).toBe(false);
    expect(isReadyToFinish([{ status: "done" }, { status: "ready-for-agent" }])).toBe(false);
    expect(isReadyToFinish([{ status: "done" }, { status: "ready-for-human" }])).toBe(false);
    expect(isReadyToFinish([{ status: "done" }, { status: "needs-info" }])).toBe(false);
    expect(isReadyToFinish([{ status: "done" }, { status: "" }])).toBe(false);
  });

  it("openForFinish returns tickets that are neither done nor wontfix", () => {
    const list = [
      { id: "csv/01", status: "done" },
      { id: "csv/02", status: "wontfix" },
      { id: "csv/03", status: "ready-for-agent" },
      { id: "csv/04", status: "needs-info" },
    ];
    expect(openForFinish(list).map((t) => t.id)).toEqual(["csv/03", "csv/04"]);
  });

  it("featureOverviewHeader formats branch, source, base and commits behind", () => {
    expect(featureOverviewHeader("feature/csv", "local", "main", 0)).toBe(
      "Feature branch feature/csv (local), 0 commits behind main",
    );
    expect(featureOverviewHeader("feature/csv", "origin", "main", 1)).toBe(
      "Feature branch feature/csv (origin), 1 commit behind main",
    );
    expect(featureOverviewHeader("feature/csv", "local", "main", 4)).toBe(
      "Feature branch feature/csv (local), 4 commits behind main",
    );
    expect(featureOverviewHeader("feature/csv", "local", "main", null)).toBe(
      "Feature branch feature/csv (local), commits behind main unknown",
    );
  });

  it("readyToFinishMessage names isengard finish, the feature branch and the base branch", () => {
    const message = readyToFinishMessage("feature/csv", "main");
    expect(message).toContain("isengard finish");
    expect(message).toContain("feature/csv");
    expect(message).toContain("main");
  });
});
