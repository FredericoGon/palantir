import { existsSync } from "node:fs";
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

/** Closes the check sandbox and discards its worktree. */
export async function closeDiscarding(
  sandbox: Sandbox,
  warn: (line: string) => void,
): Promise<void> {
  const { worktreePath } = sandbox;
  gitOk(worktreePath, "reset", "--hard", "--quiet");
  gitOk(worktreePath, "clean", "-ffdxq");
  try {
    await sandbox.close();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    warn(`Warning: could not close the check's sandbox: ${reason}`);
  }
  // A check can detach HEAD, so branch cleanup may no longer find this worktree.
  if (
    existsSync(worktreePath) &&
    !gitOk(worktreePath, "worktree", "remove", "--force", worktreePath)
  ) {
    warn(`Warning: could not remove the check's worktree at ${worktreePath}.`);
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
