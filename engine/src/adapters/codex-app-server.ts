import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { codexEnv } from "../home.ts";
import { CODEX_QUOTA_TIMEOUT_MS } from "./codex-hold.ts";

export function objectFromJson(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return asObject(value);
  } catch {
    return undefined;
  }
}

export function asObject(value: unknown): Record<string, unknown> | undefined {
  return isObject(value) ? value : undefined;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads one reply from Codex's newline-delimited stdio protocol, then stops the CLI and its app-server. */
export function requestCodexRateLimits(
  program: string,
  home: string,
  signal?: AbortSignal,
): Promise<unknown> {
  const child = spawn(program, ["app-server"], {
    cwd: home,
    env: { ...codexEnv(), CODEX_HOME: home },
    detached: true,
    stdio: ["pipe", "pipe", "ignore"],
  });
  return new Promise((resolve, reject) => {
    const lines = createInterface({ input: child.stdout });
    let reply: unknown;
    let initialized = false;
    let stopping = false;
    let timedOut = false;
    const send = (request: object): void => {
      child.stdin.write(`${JSON.stringify(request)}\n`);
    };
    const stop = (): void => {
      if (stopping) return;
      stopping = true;
      lines.close();
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // The group may already have exited. The CLI itself may still be stopping.
        child.kill("SIGKILL");
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, CODEX_QUOTA_TIMEOUT_MS);
    process.prependOnceListener("exit", stop);
    signal?.addEventListener("abort", stop, { once: true });
    child.once("error", stop);
    child.stdin.on("error", stop);
    lines.on("error", stop);
    lines.once("close", stop);
    child.once("close", () => {
      clearTimeout(timer);
      process.off("exit", stop);
      signal?.removeEventListener("abort", stop);
      if (timedOut) reject(new Error("Codex app-server timed out after 10 seconds"));
      else resolve(reply);
    });
    lines.on("line", (line) => {
      const message = objectFromJson(line);
      if (!initialized && message?.id === 1) {
        if (asObject(message.result) === undefined) {
          stop();
          return;
        }
        initialized = true;
        send({ method: "initialized" });
        send({ id: 2, method: "account/rateLimits/read" });
      } else if (initialized && message?.id === 2) {
        reply = message.result;
        stop();
      }
    });
    if (signal?.aborted) stop();
    else
      send({
        id: 1,
        method: "initialize",
        params: { clientInfo: { name: "isengard", version: "1" } },
      });
  });
}
