import { execFileSync } from "node:child_process";
import { git } from "./git.ts";

export interface PullRequestRequest {
  /** Directory of the project's git repository. */
  cwd: string;
  branch: string;
  base: string;
  title: string;
  body: string;
  /** Opens it as a draft: the work is finished but a human check remains. */
  draft?: boolean;
}

export interface Publisher {
  /** Publishes the branch and opens a pull request; returns its URL. */
  openPullRequest(request: PullRequestRequest): Promise<string>;
}

/** Pushes with git and opens the pull request with the `gh` CLI. */
export const ghPublisher: Publisher = {
  async openPullRequest({ cwd, branch, base, title, body, draft }) {
    git(cwd, "push", "-u", "origin", branch);
    const args = ["pr", "create", "--base", base, "--head", branch, "--title", title, "--body", body];
    if (draft) args.push("--draft");
    return execFileSync("gh", args, { cwd, encoding: "utf8" }).trim();
  },
};
