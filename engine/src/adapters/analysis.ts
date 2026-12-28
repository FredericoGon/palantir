import { randomUUID } from "node:crypto";
import { isAbsolute, normalize, sep } from "node:path";
import type { Sandbox } from "@ai-hero/sandcastle";
import type { AnalysisConfig } from "../config.ts";
import {
  ANALYSIS_OUTPUT_TAIL_LIMIT,
  analysisRedactor,
  incompleteAnalysisReason,
  type AnalysisRecord,
  type AnalysisResult,
} from "../core/analysis.ts";
import { isCommandFailed, type CheckCommandResult } from "../core/check.ts";
import { git, gitRaw } from "../git.ts";
import type { LiveAnalysisStatus } from "../status.ts";
import { resolveAnalysisEnv } from "./analysis-env.ts";
import {
  closeDiscarding,
  deleteCheckBranch,
  openCheckSandbox,
  type CheckSandboxParams,
} from "./check-sandbox.ts";
import { runSingleCommand } from "./run-check.ts";

export interface AnalysisParams extends CheckSandboxParams {
  readonly config: CheckSandboxParams["config"] & { readonly analysis: AnalysisConfig };
  readonly commit: string;
  readonly branch: string;
  readonly baseBranch: string;
  readonly signal?: AbortSignal;
  readonly onLine?: (line: string) => void;
  readonly warn?: (line: string) => void;
  readonly timeoutMs?: number;
}

type Redact = (text: string) => string;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function validateAnalysisCopies(cwd: string, commit: string, paths: readonly string[]): void {
  if (paths.length === 0) return;
  const tracked = [
    ...gitRaw(cwd, "ls-tree", "-rz", "--name-only", commit).split("\0"),
    ...gitRaw(cwd, "ls-files", "-z").split("\0"),
  ];
  for (const entry of paths) {
    const path = normalize(entry).split(sep).filter(Boolean).join("/");
    if (path === "." || path === ".." || path.startsWith("../") || isAbsolute(entry)) {
      throw new Error(
        `Analysis cannot copy a path outside the worktree or the whole repository: ${entry}`,
      );
    }
    if (
      path.toLowerCase().split("/").includes(".git") ||
      tracked.some(
        (file) => file === path || file.startsWith(`${path}/`) || path.startsWith(`${file}/`),
      )
    ) {
      throw new Error(
        `Analysis cannot copy a path that overlaps tracked files or Git metadata: ${entry}`,
      );
    }
  }
}

function throwIfAnalysisStopped(signal: AbortSignal | undefined, redact: Redact): void {
  if (signal?.aborted === true) {
    const reason: unknown = signal.reason;
    throw new Error(redact(messageOf(reason)));
  }
}

async function analyzeCommands(
  sandbox: Sandbox,
  params: AnalysisParams,
  commit: string,
  redact: Redact,
): Promise<AnalysisResult> {
  const commands: CheckCommandResult[] = [];
  for (const command of params.config.analysis.commands) {
    const result = await runSingleCommand({
      sandbox,
      command,
      signal: params.signal,
      timeoutMs: params.timeoutMs,
      output: { redact, limit: ANALYSIS_OUTPUT_TAIL_LIMIT, onLine: params.onLine },
    });
    commands.push(result);
    if (isCommandFailed(result)) {
      const reason = incompleteAnalysisReason(result, params.config.analysis.unreachableExitCode);
      return reason === undefined
        ? { outcome: "refused", commit, commands }
        : { outcome: "not-analyzed", reason: redact(reason), commit, commands };
    }
  }
  return { outcome: "passed", commit, commands };
}

/** Runs Analysis in a disposable sandbox at one commit. Cancellation rejects after cleanup. */
export async function runAnalysis(params: AnalysisParams): Promise<AnalysisResult> {
  const { cwd, config, signal } = params;
  const values = resolveAnalysisEnv(cwd, config);
  const redact = analysisRedactor(Object.values(values));
  const warn = (line: string) => {
    (params.warn ?? console.warn)(redact(line));
  };
  const setupWarn = (line: string) => {
    (params.packageCache?.warn ?? params.warn ?? console.warn)(redact(line));
  };
  const branch = `isengard/analysis-${randomUUID()}`;
  let commit = params.commit;
  let sandbox: Sandbox | undefined;
  let result: AnalysisResult;
  try {
    throwIfAnalysisStopped(signal, redact);
    commit = git(cwd, "rev-parse", "--verify", "--end-of-options", `${commit}^{commit}`);
    validateAnalysisCopies(cwd, commit, config.copyToWorktree);
    git(cwd, "branch", "--no-track", branch, commit);
    sandbox = await openCheckSandbox(params, branch, {
      env: {
        ...values,
        ISENGARD_BRANCH: params.branch,
        ISENGARD_BASE: params.baseBranch,
        ISENGARD_COMMIT: commit,
      },
      signal,
      warn: setupWarn,
    });
    throwIfAnalysisStopped(signal, redact);
    result = await analyzeCommands(sandbox, params, redact(commit), redact);
  } catch (error) {
    const reason =
      sandbox === undefined ? "Analysis sandbox could not start" : "Analysis could not run";
    result = {
      outcome: "not-analyzed",
      reason: redact(`${reason}: ${messageOf(error)}`),
      commit: redact(commit),
      commands: [],
    };
  } finally {
    try {
      if (sandbox !== undefined) await closeDiscarding(sandbox, warn);
    } finally {
      deleteCheckBranch(cwd, branch, warn);
    }
  }
  throwIfAnalysisStopped(signal, redact);
  return result;
}

/** What Analysis reports about itself while it runs. */
export interface AnalysisLive {
  setAnalysis(analysis: LiveAnalysisStatus): void;
}

export interface ProjectAnalysisParams extends Omit<AnalysisParams, "commit"> {
  readonly ticketPath: string;
  readonly commit?: string;
  readonly live: AnalysisLive;
  readonly log: (line: string) => void;
}

/** Runs Analysis on the branch tip (or given commit), updating live status and logging progress without findings. */
export async function runProjectAnalysis(params: ProjectAnalysisParams): Promise<AnalysisResult> {
  const commit = params.commit ?? git(params.cwd, "rev-parse", `refs/heads/${params.branch}`);
  params.live.setAnalysis({ state: "running" });
  params.log(`Running analysis for ${params.ticketPath}...`);
  const result = await runAnalysis({ ...params, commit });
  params.live.setAnalysis({ state: result.outcome });
  if (result.outcome === "not-analyzed") {
    (params.warn ?? console.warn)(
      `Warning: analysis could not be completed for ${params.ticketPath}: ${result.reason}`,
    );
  } else if (result.outcome === "passed") {
    params.log(`Analysis passed for ${params.ticketPath}.`);
  } else {
    params.log(`Analysis refused ${params.ticketPath}.`);
  }
  return result;
}

/** Short commit SHA from Git for an Analysis record, when the recorded commit is a full hash. */
export function shortAnalyzedCommit(cwd: string, record: AnalysisRecord): string | undefined {
  const commit = record.attempts.at(-1)?.commit;
  if (commit === undefined || !/^[0-9a-f]{40,64}$/i.test(commit)) return undefined;
  try {
    return git(cwd, "rev-parse", "--short", commit);
  } catch {
    return commit.slice(0, 7);
  }
}
