/** What a pull request's check says while GitHub runs it. */
export interface PullRequestCheck {
  readonly name: string;
  readonly state: "passed" | "failed" | "pending";
  /** GitHub reports an empty workflow name for check runs outside Actions. */
  readonly workflow?: string;
}

interface CheckedPullRequest {
  readonly number: number;
  readonly head: string;
  readonly checks: readonly PullRequestCheck[];
}

type CheckDecision =
  { kind: "wait"; outstanding: string[] } | { kind: "passed" } | { kind: "stop"; reason: string };

function checkKey({ name, workflow }: PullRequestCheck): string {
  return JSON.stringify([workflow, name]);
}

export function decideGitHubChecks(
  expected: CheckedPullRequest,
  current: CheckedPullRequest | null,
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
  if (failed)
    return { kind: "stop", reason: `The GitHub check ${failed.name} failed on the pushed commit.` };

  const reported = new Map<string, number>();
  const outstanding = [];
  for (const check of current.checks) {
    const key = checkKey(check);
    reported.set(key, (reported.get(key) ?? 0) + 1);
    if (check.state === "pending") outstanding.push(check.name);
  }
  for (const check of expected.checks) {
    const key = checkKey(check);
    const count = reported.get(key) ?? 0;
    if (count === 0) outstanding.push(check.name);
    else reported.set(key, count - 1);
  }
  return outstanding.length > 0 ? { kind: "wait", outstanding } : { kind: "passed" };
}
