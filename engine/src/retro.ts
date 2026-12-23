import { withQuotaRecording } from "./quota.ts";
import type { AgentProvider, Sandbox } from "@ai-hero/sandcastle";
import { withRunTotals, withSessionId } from "./agents.ts";
import { retroPrompt } from "./roles.ts";
import { sumUsage, UNKNOWN_TOKENS, type FindingKind, type RetroRecord, type Tokens } from "./records.ts";

const KINDS: readonly FindingKind[] = ["project-lesson", "role-lesson", "setup-issue", "glossary-suggestion"];
const VERDICTS = ["expected", "project-lesson", "role-lesson", "setup-issue"] as const;

export interface Finding {
  kind: FindingKind;
  summary: string;
  detail: string;
  command?: string;
  cause?: string;
}

export interface FailedCommand {
  command: string;
  cause: string;
  verdict: (typeof VERDICTS)[number];
}

export interface RetroOutput {
  findings: Finding[];
  failedCommands: FailedCommand[];
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/** Reads the `<retro>` tag from the agent's output and checks it against the schema; throws a message the agent can act on. */
export function parseRetro(stdout: string): RetroOutput {
  const matches = [...stdout.matchAll(/<retro>([\s\S]*?)<\/retro>/g)];
  const raw = matches.at(-1)?.[1];
  if (raw === undefined) throw new Error("no <retro> tag was found in the reply");
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    throw new Error(`the <retro> tag does not hold valid JSON (${(error as Error).message})`);
  }
  if (!isObject(value) || !Array.isArray(value.findings) || !Array.isArray(value.failedCommands)) {
    throw new Error(`the <retro> JSON must be an object with a "findings" list and a "failedCommands" list`);
  }
  const findings = value.findings.map((f, i): Finding => {
    if (!isObject(f) || !KINDS.includes(f.kind as FindingKind) || !text(f.summary) || !text(f.detail)) {
      throw new Error(`findings[${i}] needs a "kind" (${KINDS.join(", ")}), a "summary" and a "detail"`);
    }
    for (const key of ["command", "cause"]) {
      if (f[key] !== undefined && typeof f[key] !== "string") throw new Error(`findings[${i}].${key} must be a string`);
    }
    return f as unknown as Finding;
  });
  const failedCommands = value.failedCommands.map((c, i): FailedCommand => {
    if (!isObject(c) || !text(c.command) || !text(c.cause) || !VERDICTS.includes(c.verdict as never)) {
      throw new Error(`failedCommands[${i}] needs a "command", a "cause" and a "verdict" (${VERDICTS.join(", ")})`);
    }
    return c as unknown as FailedCommand;
  });
  return { findings, failedCommands };
}

const addTokens = (a: Tokens | undefined, b: Tokens): Tokens => {
  if (!a) return b;
  const add = (x: number | null, y: number | null) => (x === null && y === null ? null : (x ?? 0) + (y ?? 0));
  return {
    input: add(a.input, b.input),
    output: add(a.output, b.output),
    cacheRead: add(a.cacheRead, b.cacheRead),
    cacheWrite: add(a.cacheWrite, b.cacheWrite),
  };
};

const retryPrompt = (problem: string) =>
  `Your reply did not hold a valid <retro> tag: ${problem}. Reply again with only the <retro> tag, as the retro instructions describe. Do not change any files.`;

export interface RetroRun {
  record: RetroRecord;
  output?: RetroOutput;
}

/**
 * Resumes the run's agent session with the retro prompt and reads its findings. The retro runs in the same
 * sandbox. It never throws: whatever goes wrong is recorded as `skipped` or `failed`, and the run's and
 * the ticket's outcomes stay as they were.
 */
export async function runRetro(params: {
  enabled: boolean;
  sandbox: Sandbox;
  agent: AgentProvider;
  /** The session id the run's stream reported, or the one Sandcastle returned. */
  sessionId: string | undefined;
  name: string;
  /** Skips the retro for this reason, before anything else is checked. */
  skipReason?: string;
  /** Aborted when the session is stopped at once; no retro runs after that. */
  signal?: AbortSignal;
  /** Added to the retro prompt, for what only this role's retro needs to be told. */
  promptExtra?: string | undefined;
}): Promise<RetroRun> {
  const skipped = (reason: string): RetroRun => ({
    record: { outcome: "skipped", reason, tokens: { ...UNKNOWN_TOKENS }, commits: [], findings: [] },
  });
  if (params.skipReason) return skipped(params.skipReason);
  if (params.signal?.aborted) return skipped("the session was stopped");
  if (!params.enabled) return skipped(`retros are turned off ("retro": false in .isengard/config.json)`);
  if (!params.agent.sessionStorage) return skipped(`the ${params.agent.name} agent provider cannot resume a session`);
  if (!params.sessionId) return skipped("the run's agent session id was not captured, so the session cannot be resumed");

  let sessionId: string = params.sessionId;
  let prompt = params.promptExtra ? `${retroPrompt()}\n\n${params.promptExtra}` : retroPrompt();
  let tokens: Tokens | undefined;
  const commits: string[] = [];
  let problem = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const session = withSessionId(params.agent);
    const totals = withRunTotals(withQuotaRecording(session.agent));
    try {
      const result = await params.sandbox.run({
        agent: totals.agent,
        prompt,
        resumeSession: sessionId,
        name: `${params.name}-retro`,
        signal: params.signal,
      });
      commits.push(...result.commits.map((c) => c.sha));
      tokens = addTokens(tokens, totals.tokens() ?? sumUsage(result.iterations));
      sessionId = result.iterations.at(-1)?.sessionId || session.sessionId() || sessionId;
      try {
        const output = parseRetro(result.stdout);
        return {
          output,
          record: {
            outcome: "done",
            tokens: tokens ?? { ...UNKNOWN_TOKENS },
            commits,
            findings: output.findings.map((f) => ({ kind: f.kind, summary: f.summary })),
          },
        };
      } catch (error) {
        problem = (error as Error).message;
        prompt = retryPrompt(problem);
      }
    } catch (error) {
      return {
        record: {
          outcome: "failed",
          reason: (error as Error).message,
          tokens: tokens ?? { ...UNKNOWN_TOKENS },
          commits,
          findings: [],
        },
      };
    }
  }
  return {
    record: { outcome: "failed", reason: `invalid retro output after one retry: ${problem}`, tokens: tokens ?? { ...UNKNOWN_TOKENS }, commits, findings: [] },
  };
}
