import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { antigravityEnv, antigravityHome, antigravityTokenFile } from "./home.ts";

const usage = "Usage: isengard login antigravity [--remove]";

/** Runs `agy` attached to the terminal, against Isengard's own sign-in. Returns the exit code, or undefined when `agy` is missing. */
function agy(args: string[]): number | undefined {
  const result = spawnSync("agy", args, { stdio: "inherit", env: antigravityEnv() });
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") return undefined;
  return result.status ?? 1;
}

/** `isengard login antigravity [--remove]`. Returns the exit code. */
export function login(args: string[]): number {
  if (args[0] !== "antigravity" || args.length > 2 || (args.length === 2 && args[1] !== "--remove")) {
    console.error(usage);
    return 2;
  }
  const folder = antigravityHome();
  if (args[1] === "--remove") {
    rmSync(folder, { recursive: true, force: true });
    console.log(`Removed ${folder}. Access can also be revoked in your Google account's settings.`);
    return 0;
  }
  const probe = spawnSync("agy", ["--version"], { stdio: "ignore", env: antigravityEnv() });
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
