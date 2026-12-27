import type { Sandbox, SandboxProvider } from "@ai-hero/sandcastle";
import { buildSandboxWithoutAgent } from "../agents.ts";
import type { Config } from "../config.ts";
import { gitOk } from "../git.ts";
import { removeBranchWorktrees } from "./branches.ts";
import { createReadySandbox } from "./ready-sandbox.ts";

/** What a sandbox for the project's check with no agent needs. */
export interface CheckSandboxParams {
  readonly cwd: string;
  readonly config: Pick<Config, "sandbox" | "setup" | "copyToWorktree">;
  /** Replaces the sandbox the project chose; for tests. */
  readonly sandbox?: SandboxProvider | undefined;
}

/** Creates a check's sandbox on `branch` with the project's `setup` and no agent; Isengard keeps Ctrl-C. */
export async function openCheckSandbox(
  params: CheckSandboxParams,
  branch: string,
): Promise<Sandbox> {
  const sigintBefore = new Set(process.listeners("SIGINT"));
  const copy = params.config.copyToWorktree;
  try {
    return await createReadySandbox(
      {
        branch,
        sandbox: params.sandbox ?? (await buildSandboxWithoutAgent(params.config.sandbox)),
        cwd: params.cwd,
        ...(copy.length > 0 ? { copyToWorktree: [...copy] } : {}),
      },
      params.config.setup,
    );
  } finally {
    // Sandcastle's own handler would exit the process at once.
    for (const listener of process.listeners("SIGINT")) {
      if (!sigintBefore.has(listener)) process.off("SIGINT", listener);
    }
  }
}

/** Throws away whatever the check left in the worktree, so that closing removes it, then closes the sandbox. */
export async function closeDiscarding(
  sandbox: Sandbox,
  warn: (line: string) => void,
): Promise<void> {
  gitOk(sandbox.worktreePath, "reset", "--hard", "--quiet");
  gitOk(sandbox.worktreePath, "clean", "-ffdxq");
  try {
    await sandbox.close();
  } catch (error) {
    warn(`Warning: could not close the check's sandbox: ${(error as Error).message}`);
  }
}

/** Deletes a temporary branch after its check sandbox closes. */
export function deleteCheckBranch(cwd: string, branch: string, warn: (line: string) => void): void {
  if (!gitOk(cwd, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`)) return;
  if (gitOk(cwd, "branch", "--delete", "--force", branch)) return;
  removeBranchWorktrees(cwd, branch);
  if (!gitOk(cwd, "branch", "--delete", "--force", branch)) {
    warn(`Warning: could not delete the temporary branch ${branch}.`);
  }
}
