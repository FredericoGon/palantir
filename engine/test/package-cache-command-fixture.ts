import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import {
  createBindMountSandboxProvider,
  type ExecResult,
  type SandboxExecOptions,
} from "@ai-hero/sandcastle";
import { afterEach, expect, vi } from "vitest";
import type { SandboxOptions } from "../src/agents.ts";

const inFill = 'case "$(git branch --show-current)" in isengard/package-cache-*)';
export const CACHE_SETUP = `${inFill}
  mkdir -p ~/.npm/_cacache && touch ~/.npm/_cacache/download ;;
  *) test -f ~/.npm/_cacache/download && touch setup-saw-copy ;;
esac`;
export const BROKEN_FILL = `${inFill} exit 17 ;; esac`;
export const STOP_FILL = `${inFill} echo stop-during-fill; exec sleep 15 ;; esac`;

export const cacheSandbox = {
  ready: true,
  stopped: false,
  mounts: [] as string[],
  beforeReady: undefined as (() => Promise<void>) | undefined,
};

export function runShell(command: string, cwd: string, home: string, options?: SandboxExecOptions) {
  return new Promise<ExecResult>((resolve, reject) => {
    const child = spawn("sh", ["-c", command], {
      cwd,
      env: { ...process.env, HOME: home },
      signal: options?.signal,
    });
    let stdout = "";
    let stderr = "";
    let error: Error | undefined;
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    createInterface({ input: child.stdout }).on("line", (line) => {
      options?.onLine?.(line);
      if (line !== "stop-during-fill") return;
      cacheSandbox.stopped = true;
      process.emit("SIGINT");
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (failure) => {
      error = failure;
    });
    child.on("close", (code) => {
      if (error === undefined) resolve({ stdout, stderr, exitCode: code ?? 1 });
      else reject(error);
    });
  });
}

vi.mock("@ai-hero/sandcastle/sandboxes/bwrap", () => ({
  bwrap(options?: SandboxOptions) {
    if (!cacheSandbox.ready) throw new Error("Sandbox unavailable");
    for (const mount of options?.mounts ?? []) {
      expect(mount.readonly).toBe(true);
      cacheSandbox.mounts.push(mount.hostPath);
    }
    return createBindMountSandboxProvider({
      name: "bwrap",
      env: options?.env ?? {},
      async create({ worktreePath }) {
        await cacheSandbox.beforeReady?.();
        const home = mkdtempSync(join(tmpdir(), "package-cache-command-home-"));
        return {
          worktreePath,
          exec: (command, execOptions) =>
            runShell(command, execOptions?.cwd ?? worktreePath, home, execOptions),
          copyFileIn: () => Promise.reject(new Error("Unexpected copy in")),
          copyFileOut: () => Promise.reject(new Error("Unexpected copy out")),
          close() {
            rmSync(home, { recursive: true, force: true });
            return Promise.resolve();
          },
        };
      },
    });
  },
}));

afterEach(() => {
  cacheSandbox.ready = true;
  cacheSandbox.stopped = false;
  cacheSandbox.mounts.length = 0;
  cacheSandbox.beforeReady = undefined;
});
