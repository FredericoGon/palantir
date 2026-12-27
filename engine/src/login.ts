import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { constants as osConstants } from "node:os";
import { findExecutableOnPath } from "./adapters/executable.ts";
import { tryHoldCodex } from "./adapters/codex-hold.ts";
import {
  antigravityEnv,
  antigravityHome,
  antigravityTokenFile,
  codexEnv,
  codexHome,
  prepareCodexHome,
  removeCompletely,
} from "./home.ts";

const usage =
  "Usage: isengard login antigravity [--remove]\n       isengard login codex [--remove]";
const missingCodex =
  "codex was not found on your PATH. Install the Codex CLI, then run this again.";

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  return typeof error.code === "string" ? error.code : undefined;
}

function signalExitCode(signal: NodeJS.Signals | null): number {
  if (signal !== null) {
    const num = new Map(Object.entries(osConstants.signals)).get(signal);
    if (num !== undefined) return 128 + num;
  }
  return 1;
}

/** Runs `agy` attached to the terminal, against Isengard's own sign-in. Returns the exit code, or undefined when `agy` is missing. */
function agy(args: string[]): number | undefined {
  const result = spawnSync("agy", args, { stdio: "inherit", env: antigravityEnv() });
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") return undefined;
  return result.status ?? 1;
}

function loginAntigravity(remove: boolean): number {
  const folder = antigravityHome();
  if (remove) {
    rmSync(folder, { recursive: true, force: true });
    console.log(`Removed ${folder}. Access can also be revoked in your Google account's settings.`);
    return 0;
  }
  const probe = spawnSync("agy", ["--version"], { stdio: "ignore" });
  if ((probe.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
    console.error("agy was not found on your PATH. Install the Antigravity CLI (https://antigravity.google), then run this again.");
    return 1;
  }
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  chmodSync(folder, 0o700);
  const loggedIn = agy(["login", "--no-browser"]);
  const status = agy(["login", "--status"]);
  if (loggedIn === undefined || status === undefined) {
    console.error("agy was not found on your PATH. Install the Antigravity CLI (https://antigravity.google), then run this again.");
    return 1;
  }
  if (status === 0) {
    console.log(`Signed in to Antigravity for Isengard${existsSync(antigravityTokenFile()) ? `. Token file: ${antigravityTokenFile()}` : "."}`);
    return 0;
  }
  console.error("The sign-in did not succeed: `agy login --status` failed. Run `isengard login antigravity` again.");
  return 1;
}

type CodexRunResult =
  | { readonly missing: true }
  | { readonly missing: false; readonly code: number; readonly signal: NodeJS.Signals | null };

/** Runs `codex` attached to the terminal against Isengard's sign-in while forwarding termination signals cleanly. */
function runCodex(args: readonly string[], env: NodeJS.ProcessEnv): Promise<CodexRunResult> {
  return new Promise<CodexRunResult>((resolve, reject) => {
    let interrupted: NodeJS.Signals | null = null;
    const child = spawn("codex", args, { stdio: "inherit", env });
    const onSigint = (): void => {
      interrupted = "SIGINT";
      if (!process.stdin.isTTY) child.kill("SIGINT");
    };
    const onSigterm = (): void => {
      interrupted = "SIGTERM";
      child.kill("SIGTERM");
    };
    const onSighup = (): void => {
      interrupted = "SIGHUP";
      child.kill("SIGHUP");
    };
    const cleanup = (): void => {
      process.off("SIGINT", onSigint);
      process.off("SIGTERM", onSigterm);
      process.off("SIGHUP", onSighup);
    };
    process.on("SIGINT", onSigint);
    process.on("SIGTERM", onSigterm);
    process.on("SIGHUP", onSighup);
    child.once("error", (error) => {
      cleanup();
      if (errorCode(error) === "ENOENT") resolve({ missing: true });
      else reject(error);
    });
    child.once("exit", (status, signal) => {
      cleanup();
      const finalSignal = signal ?? interrupted;
      const code = finalSignal !== null ? signalExitCode(finalSignal) : (status ?? 1);
      resolve({ missing: false, code, signal: finalSignal });
    });
  });
}

function removeCodex(): number {
  const folder = codexHome();
  removeCompletely(folder);
  console.log(
    `Removed ${folder}. To end this sign-in in your ChatGPT account, sign out of active sessions in ChatGPT's account security settings.`,
  );
  return 0;
}

const ownCodexWarning =
  "Finish the sign-in here. If Codex suggests another command, such as `codex login --device-auth`, don't run it: it signs in your own Codex, not Isengard's.\n";

async function signInCodex(): Promise<number> {
  if (findExecutableOnPath("codex") === undefined) {
    console.error(missingCodex);
    return 1;
  }
  const env = codexEnv();
  try {
    prepareCodexHome();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
  console.log(ownCodexWarning);
  const loggedIn = await runCodex(["login"], env);
  if (loggedIn.missing) {
    console.error(missingCodex);
    return 1;
  }
  if (loggedIn.signal !== null) return loggedIn.code;
  const status = await runCodex(["login", "status"], env);
  if (status.missing) {
    console.error(missingCodex);
    return 1;
  }
  if (status.signal !== null) return status.code;
  if (loggedIn.code === 0 && status.code === 0) {
    console.log("Signed in to Codex for Isengard.");
    return 0;
  }
  if (status.code !== 0) {
    console.error(
      "The sign-in did not succeed: `codex login status` failed. Run `isengard login codex` again.",
    );
    return 1;
  }
  console.error(
    "The sign-in did not complete: `codex login` failed. Run `isengard login codex` again.",
  );
  return 1;
}

async function loginCodex(remove: boolean): Promise<number> {
  const held = tryHoldCodex({ kind: remove ? "remove" : "login" });
  if (!held.taken) {
    console.error(held.refusal);
    return 1;
  }
  try {
    return remove ? removeCodex() : await signInCodex();
  } finally {
    held.handle.release();
  }
}

/** `isengard login <antigravity | codex> [--remove]`. Returns the exit code. */
export async function login(args: string[]): Promise<number> {
  const provider = args.at(0);
  const flag = args.at(1);
  const validProvider = provider === "antigravity" || provider === "codex";
  if (!validProvider || args.length > 2 || (args.length === 2 && flag !== "--remove")) {
    console.error(usage);
    return 2;
  }
  const remove = flag === "--remove";
  return provider === "antigravity" ? loginAntigravity(remove) : loginCodex(remove);
}
