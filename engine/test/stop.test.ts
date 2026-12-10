import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stop } from "../src/stop.ts";

let dir: string;
let child: ChildProcess | undefined;

const writeStatus = (status: object) => {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/status.json"), JSON.stringify(status));
};

/** A process that appends a line to a file for every SIGINT it gets. */
async function listener(): Promise<number> {
  const file = join(dir, "signals");
  child = spawn(
    process.execPath,
    ["-e", `process.on("SIGINT",()=>require("fs").appendFileSync(${JSON.stringify(file)},"x"));console.log("ready");setInterval(()=>{},1000)`],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  await new Promise<void>((resolve) => child!.stdout!.once("data", () => resolve()));
  return child.pid!;
}

const signals = async (count: number): Promise<number> => {
  for (let i = 0; i < 100; i++) {
    const n = existsSync(join(dir, "signals")) ? readFileSync(join(dir, "signals"), "utf8").length : 0;
    if (n >= count) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  await new Promise((r) => setTimeout(r, 150));
  return existsSync(join(dir, "signals")) ? readFileSync(join(dir, "signals"), "utf8").length : 0;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-stop-"));
});

afterEach(() => {
  child?.kill("SIGKILL");
  child = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe("isengard stop", () => {
  it("signals a live session once", async () => {
    const pid = await listener();
    writeStatus({ state: "running", pid });
    const logs: string[] = [];
    expect(await stop({ cwd: dir, log: (l) => logs.push(l) })).toEqual({ pid, target: "session" });
    expect(await signals(1)).toBe(1);
    expect(logs.join("\n")).toContain(`session (pid ${pid})`);
  });

  it("signals a live session twice with --now", async () => {
    const pid = await listener();
    writeStatus({ state: "running", pid });
    await stop({ cwd: dir, now: true, log: () => {} });
    expect(await signals(2)).toBe(2);
  });

  it("signals the watch rather than the session when a watch is alive", async () => {
    const pid = await listener();
    writeStatus({ state: "ended", pid: 2 ** 22 + 7, watch: { pid } });
    expect(await stop({ cwd: dir, log: () => {} })).toEqual({ pid, target: "watch" });
    expect(await signals(1)).toBe(1);
  });

  it("says so and signals nothing when nothing is alive", async () => {
    const logs: string[] = [];
    expect((await stop({ cwd: dir, log: (l) => logs.push(l) })).pid).toBeNull();
    expect(logs).toEqual(["Nothing is running in this project."]);
  });

  it("counts a gone pid as nothing alive", async () => {
    writeStatus({ state: "running", pid: 2 ** 22 + 7 });
    const logs: string[] = [];
    expect((await stop({ cwd: dir, log: (l) => logs.push(l) })).pid).toBeNull();
    expect(logs[0]).toContain("Nothing is running");
  });

  it("says nothing is running when the session ended and no watch is alive", async () => {
    writeStatus({ state: "ended", pid: process.pid });
    expect((await stop({ cwd: dir, log: () => {} })).pid).toBeNull();
  });
});
