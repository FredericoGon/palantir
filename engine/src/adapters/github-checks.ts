import { setTimeout as delay } from "node:timers/promises";
import { decideGitHubChecks } from "../core/github-checks.ts";
import type { OpenPullRequest, Publisher } from "../publisher.ts";

const POLL_INTERVAL_MS = 15_000;
const WAIT_LIMIT_MS = 20 * 60_000;
const STOPPED = "The merge was stopped while waiting for GitHub checks.";

interface GitHubCheckWait {
  readonly publisher: Pick<Publisher, "findOpenPullRequest">;
  readonly cwd: string;
  readonly branch: string;
  readonly previous: OpenPullRequest;
  readonly head: string;
  readonly signal?: AbortSignal | undefined;
  readonly now?: (() => Date) | undefined;
  readonly sleep?: ((ms: number, signal?: AbortSignal) => Promise<void>) | undefined;
}

/** Returns the reason the merge must stop, or undefined when all checks pass. */
export async function waitForGitHubChecks(wait: GitHubCheckWait): Promise<string | undefined> {
  const { publisher, cwd, branch, previous, head } = wait;
  const signal = wait.signal ?? new AbortController().signal;
  const now = wait.now ?? (() => new Date());
  const sleep = wait.sleep ?? ((ms, signal) => delay(ms, undefined, { signal }));
  const started = now().getTime();
  const deadline = started + WAIT_LIMIT_MS;
  const expected = { number: previous.number, head, checks: previous.checks };
  let outstanding = previous.checks.map(({ name }) => name);
  let nextPoll = started + POLL_INTERVAL_MS;

  try {
    signal.throwIfAborted();
    for (;;) {
      await sleep(Math.max(0, Math.min(nextPoll, deadline) - now().getTime()), signal);
      signal.throwIfAborted();
      const polledAt = now().getTime();
      const remaining = deadline - polledAt;
      if (remaining <= 0) break;
      nextPoll = polledAt + POLL_INTERVAL_MS;

      const timeoutMs = Math.min(POLL_INTERVAL_MS, remaining);
      const current = await publisher
        .findOpenPullRequest({ cwd, branch, signal, timeoutMs })
        .catch(() => undefined);
      signal.throwIfAborted();
      if (now().getTime() >= deadline) break;
      if (current === undefined) continue;

      const decision = decideGitHubChecks(expected, current);
      if (decision.kind === "passed") return undefined;
      if (decision.kind === "stop") return decision.reason;
      outstanding = decision.outstanding;
    }
  } catch (error) {
    if (signal.aborted) return STOPPED;
    throw error;
  }
  return `GitHub checks did not pass within 20 minutes. Still waiting for: ${[...new Set(outstanding)].join(", ")}.`;
}
