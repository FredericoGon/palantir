/** What tells a pull request's checks apart. */
export interface CheckName {
  readonly name: string;
  /** GitHub reports an empty workflow name for check runs outside Actions. */
  readonly workflow?: string;
}

/** What a pull request's check says while GitHub runs it. */
export interface PullRequestCheck extends CheckName {
  readonly state: "passed" | "failed" | "pending";
}

interface CheckedPullRequest {
  readonly number: number;
  readonly head: string;
  readonly checks: readonly PullRequestCheck[];
}

/** The pull request at the commit to merge, with the checks that must report on that commit. */
export interface ExpectedPullRequest {
  readonly number: number;
  readonly head: string;
  readonly checks: readonly CheckName[];
}

export type CheckDecision =
  { kind: "wait"; outstanding: string[] } | { kind: "passed" } | { kind: "stop"; reason: string };

function checkKey({ name, workflow }: CheckName): string {
  return JSON.stringify([workflow, name]);
}

export function decideGitHubChecks(
  expected: ExpectedPullRequest,
  current: CheckedPullRequest | null,
  pushed: boolean,
): CheckDecision {
  if (current?.number !== expected.number) {
    return { kind: "stop", reason: "The pull request was closed while waiting for GitHub checks." };
  }
  if (current.head !== expected.head) {
    return {
      kind: "stop",
      reason: "The pull request head changed while waiting for GitHub checks.",
    };
  }
  const failed = current.checks.find((check) => check.state === "failed");
  if (failed) {
    const target = pushed ? "the pushed commit" : "the pull request";
    return { kind: "stop", reason: `The GitHub check ${failed.name} failed on ${target}.` };
  }

  const reported = new Set(current.checks.map(checkKey));
  const outstanding = [];
  for (const check of current.checks) {
    if (check.state === "pending") outstanding.push(check.name);
  }
  for (const check of expected.checks) {
    if (!reported.has(checkKey(check))) outstanding.push(check.name);
  }
  return outstanding.length > 0 ? { kind: "wait", outstanding } : { kind: "passed" };
}
