import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CLAIM_FILE,
  claimFileStore,
  processStart,
  realProcesses,
} from "../src/adapters/claim-files.ts";
import { CLAIM_SCHEMA_VERSION, type Claim } from "../src/core/claim.ts";
import type { Terminal } from "../src/choice.ts";
import { stop } from "../src/stop.ts";
import { run, type RunOptions } from "../src/session.ts";
import { declareClaudeToken } from "./claude-token-fixture.ts";
import { timeLimit } from "./time-limit.ts";

vi.setConfig({ testTimeout: timeLimit(60_000) });

let dir: string;
const noop = (): void => undefined;
const children: ChildProcess[] = [];
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const claimPath = () => join(dir, ".isengard", CLAIM_FILE);

const adapter = new URL("../src/adapters/claim-files.ts", import.meta.url).href;
const core = new URL("../src/core/claim.ts", import.meta.url).href;

/** A process that waits for `go`, claims the project once, reports "won" or "lost", then stays alive until killed. */
function claimer(go: string): { result: Promise<string>; child: ChildProcess } {
  const script = `
    import { existsSync } from "node:fs";
    import { claimFileStore, realProcesses } from ${JSON.stringify(adapter)};
    import { takeClaim } from ${JSON.stringify(core)};
    while (!existsSync(${JSON.stringify(go)})) await new Promise((r) => setTimeout(r, 2));
    const r = takeClaim(claimFileStore(${JSON.stringify(dir)}), realProcesses, "run", () => new Date());
    console.log(r.taken ? (r.takeover ? "won-takeover" : "won") : "lost");
    setInterval(() => {}, 1000);
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  children.push(child);
  return {
    child,
    result: new Promise((resolve) =>
      child.stdout.once("data", (d: Buffer) => {
        resolve(String(d).trim());
      }),
    ),
  };
}

const deadPid = async (): Promise<number> => {
  const child = spawn(process.execPath, ["-e", "0"], { stdio: "ignore" });
  await new Promise((r) => child.once("exit", r));
  return child.pid ?? 0;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-claim-"));
});
afterEach(() => {
  for (const c of children.splice(0)) c.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true });
});

describe("the claim's process check", () => {
  it("gives the same start time for this process every time, and none for an ended one", async () => {
    const start = processStart(process.pid);
    expect(start).toBeTruthy();
    expect(processStart(process.pid)).toBe(start);
    expect(realProcesses.inspect(process.pid)).toEqual({ state: "alive", start });
    const child = spawn(process.execPath, ["-e", "0"], { stdio: "ignore" });
    await new Promise((r) => child.once("exit", r));
    expect(realProcesses.inspect(child.pid ?? 0)).toEqual({ state: "gone" });
  });

  it("keeps the start time under another locale and zone", () => {
    const start = processStart(process.pid);
    const env = { ...process.env, LC_ALL: "de_DE.UTF-8", TZ: "Pacific/Auckland" };
    const script = `import { processStart } from ${JSON.stringify(adapter)}; console.log(processStart(${String(process.pid)}))`;
    expect(
      execFileSync(process.execPath, ["--input-type=module", "-e", script], {
        env,
        encoding: "utf8",
      }).trim(),
    ).toBe(start);
  });
});

describe("the claim file", () => {
  it("is hidden from git, also when it is the first thing in the project's Isengard folder", () => {
    git(dir, "init", "-b", "main");
    claimFileStore(dir).create({
      schemaVersion: CLAIM_SCHEMA_VERSION,
      pid: 1,
      processStart: null,
      command: "run",
      claimedAt: "t",
    });
    expect(git(dir, "status", "--porcelain")).toBe("");
  });

  it("holds only a version, pid, start time, command and time", () => {
    const store = claimFileStore(dir);
    const claim: Claim = {
      schemaVersion: CLAIM_SCHEMA_VERSION,
      pid: 1,
      processStart: "x",
      command: "run",
      claimedAt: "t",
    };
    expect(store.create(claim)).toBe(true);
    expect(store.create(claim)).toBe(false);
    expect(Object.keys(JSON.parse(readFileSync(claimPath(), "utf8")) as object).sort()).toEqual([
      "claimedAt",
      "command",
      "pid",
      "processStart",
      "schemaVersion",
    ]);
  });

  it("exactly one of several simultaneous processes gets a free project", async () => {
    const go = join(dir, "go");
    const racers = Array.from({ length: 6 }, () => claimer(go));
    await new Promise((r) => setTimeout(r, 500));
    writeFileSync(go, "");
    const results = await Promise.all(racers.map((r) => r.result));
    expect(results.filter((r) => r === "won")).toHaveLength(1);
    expect(results.filter((r) => r === "lost")).toHaveLength(5);
  });

  it("exactly one of several simultaneous processes takes over the same stale claim", async () => {
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    writeFileSync(
      claimPath(),
      JSON.stringify({
        schemaVersion: 1,
        pid: await deadPid(),
        processStart: "old",
        command: "run",
        claimedAt: "t",
      }),
    );
    const go = join(dir, "go");
    const racers = Array.from({ length: 6 }, () => claimer(go));
    await new Promise((r) => setTimeout(r, 500));
    writeFileSync(go, "");
    const results = await Promise.all(racers.map((r) => r.result));
    expect(results.filter((r) => r === "won-takeover")).toHaveLength(1);
    expect(results.filter((r) => r === "lost")).toHaveLength(5);
  });

  it("is taken over after the holder is killed", async () => {
    const holder = claimer(join(dir, "go-now"));
    writeFileSync(join(dir, "go-now"), "");
    expect(await holder.result).toBe("won");
    holder.child.kill("SIGKILL");
    await new Promise((r) => holder.child.once("exit", r));
    const next = claimer(join(dir, "go-now"));
    expect(await next.result).toBe("won-takeover");
  });
});

const TICKET = ".scratch/f/issues/01-a.md";
const fakeAgent = (script: string): AgentProvider => ({
  name: "fake",
  env: {},
  captureSessions: false,
  buildPrintCommand: () => ({ command: `sh -c '${script.replaceAll("'", "'\\''")}'` }),
  parseStreamLine: () => [],
});
const finish =
  "perl -pi -e 's/^\\*\\*Status:\\*\\* ready-for-agent/**Status:** done/' .scratch/f/issues/*.md && git add -A && git commit -qm work";
const publisher = { openPullRequest: () => Promise.resolve("https://example.test/pull/1") };
const opts = (log: string[], extra: Partial<RunOptions> = {}): RunOptions => ({
  cwd: dir,
  dryRun: false,
  log: (l: string) => log.push(l),
  warn: (l: string) => log.push(l),
  agent: (role: string) => fakeAgent(role === "reviewer" ? "true" : finish),
  sandbox: noSandbox(),
  publisher,
  ...extra,
});
const claimJson = (pid: number, start: string | null) =>
  JSON.stringify({
    schemaVersion: 1,
    pid,
    processStart: start,
    command: "run",
    claimedAt: new Date().toISOString(),
  });

function projectWithTwoTickets(): void {
  const remote = mkdtempSync(join(tmpdir(), "isengard-claim-remote-"));
  git(remote, "init", "--bare", "-b", "main");
  git(dir, "init", "-b", "main");
  declareClaudeToken(dir);
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "remote", "add", "origin", remote);
  mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
  writeFileSync(join(dir, ".scratch/f/spec.md"), "# Spec for f\n");
  const ready = "\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n";
  writeFileSync(join(dir, TICKET), `# Add the thing${ready}`);
  writeFileSync(join(dir, ".scratch/f/issues/02-b.md"), `# Second${ready}`);
  git(dir, "add", "-A");
  git(dir, "commit", "-m", "tickets");
}

describe("isengard run and the claim", () => {
  beforeEach(projectWithTwoTickets);

  it("refuses a second run during a session, naming the ticket at work, and each ticket runs once", async () => {
    const started = join(dir, "started");
    const release = join(dir, "release");
    const slow = `echo x >> ${started}; while [ ! -e ${release} ]; do sleep 0.1; done; ${finish}`;
    const first = run(
      opts([], { agent: (role) => fakeAgent(role === "reviewer" ? "true" : slow) }),
    );
    for (const end = Date.now() + timeLimit(30_000); Date.now() < end && !existsSync(started);)
      await new Promise((r) => setTimeout(r, 100));
    const second = run(
      opts([], {
        agent: () => {
          throw new Error("started an agent");
        },
      }),
    );
    await expect(second).rejects.toThrow(
      /A session is running in this project \(pid \d+, isengard run, since .*, working on f\/01\)\. Wait for it or run `isengard stop`\./,
    );
    writeFileSync(release, "");
    const result = await first;
    expect(result.results.map((r) => `${r.ticket.id}:${r.outcome}`)).toEqual([
      "f/01:done",
      "f/02:done",
    ]);
    expect(readFileSync(started, "utf8")).toBe("x\nx\n");
    expect(existsSync(claimPath())).toBe(false);
  });

  it("refuses a second start in the same process, and works again once the first has ended", async () => {
    const first = run(opts([], { agent: () => fakeAgent(`sleep 1; ${finish}`), maxTickets: 1 }));
    await new Promise((r) => setTimeout(r, 300));
    await expect(run(opts([]))).rejects.toThrow(/A session is running/);
    await first;
    await expect(run(opts([], { maxTickets: 1 }))).resolves.toBeDefined();
  });

  it("takes over a claim left by a crash, with one line, and gives its own up", async () => {
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    writeFileSync(claimPath(), claimJson(await deadPid(), "old"));
    const log: string[] = [];
    await run(opts(log, { maxTickets: 1 }));
    expect(log.filter((l) => l.startsWith("The last session"))).toHaveLength(1);
    expect(existsSync(claimPath())).toBe(false);
  });

  it("gives the claim up after a refusal for another reason and after nothing was ready", async () => {
    await expect(run(opts([], { ticket: "f/09" }))).rejects.toThrow(/Unknown ticket/);
    expect(existsSync(claimPath())).toBe(false);
    writeFileSync(join(dir, TICKET), "# Add the thing\n\n**Status:** done\n");
    writeFileSync(join(dir, ".scratch/f/issues/02-b.md"), "# Second\n\n**Status:** done\n");
    git(dir, "commit", "-qam", "all done");
    await run(opts([]));
    expect(existsSync(claimPath())).toBe(false);
  });

  it("makes a dry run refuse while the project is held, and never take, remove or report a claim", async () => {
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    const live = claimJson(process.pid, processStart(process.pid));
    writeFileSync(claimPath(), live);
    await expect(run(opts([], { dryRun: true }))).rejects.toThrow(/no ticket started yet/);
    expect(readFileSync(claimPath(), "utf8")).toBe(live);
    const stale = claimJson(await deadPid(), "old");
    writeFileSync(claimPath(), stale);
    const log: string[] = [];
    await run(opts(log, { dryRun: true }));
    expect(readFileSync(claimPath(), "utf8")).toBe(stale);
    expect(log.join("\n")).not.toContain("The last session");
  });
});

describe("ending a run that has not started a ticket", () => {
  beforeEach(projectWithTwoTickets);

  it("ends at a Ctrl-C sent while it is still starting up, with no ticket started and no claim left", async () => {
    const fetching = join(dir, "fetching");
    const uploadPack = join(dir, "slow-upload-pack");
    writeFileSync(
      uploadPack,
      `#!/bin/sh\ntouch ${fetching}\nsleep 2\nexec git-upload-pack "$@"\n`,
      { mode: 0o755 },
    );
    git(dir, "config", "remote.origin.uploadpack", uploadPack);
    git(dir, "push", "-q", "origin", "main");
    const cli = join(import.meta.dirname, "../src/cli.ts");
    const child = spawn(process.execPath, [cli, "run"], { cwd: dir, stdio: "ignore" });
    children.push(child);
    const exited = new Promise((r) => child.once("exit", r));
    for (const end = Date.now() + timeLimit(5_000); Date.now() < end && !existsSync(fetching);)
      await new Promise((r) => setTimeout(r, 50));
    expect(existsSync(claimPath())).toBe(true);
    child.kill("SIGINT");
    expect(await exited).toBe(130);
    expect(existsSync(claimPath())).toBe(false);
    expect(git(dir, "branch", "--list", "sandcastle/*")).toBe("");
  });

  it("with `isengard stop --now` is no error when the first signal already ended it", async () => {
    const go = join(dir, "go");
    const holder = claimer(go);
    writeFileSync(go, "");
    expect(await holder.result).toBe("won");
    await expect(stop({ cwd: dir, now: true, log: noop })).resolves.toEqual({
      pid: holder.child.pid,
      target: "session",
    });
  });
});

/** A terminal whose provider question is never answered. */
function waitingTerminal(): { terminal: Terminal; asked: Promise<void>; closed: () => boolean } {
  let closed = false;
  let markAsked: () => void = noop;
  const asked = new Promise<void>((r) => {
    markAsked = r;
  });
  const terminal: Terminal = {
    print: noop,
    ask: () => {
      markAsked();
      return new Promise<string>(noop);
    },
    close: () => {
      closed = true;
    },
  };
  return { asked, closed: () => closed, terminal };
}

function twoProviders(): void {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(
    join(dir, ".isengard/config.json"),
    JSON.stringify({
      sandbox: "bwrap",
      providers: [{ name: "claude-code" }, { name: "antigravity" }],
    }),
  );
}

describe("a run waiting at the provider question", () => {
  beforeEach(() => {
    projectWithTwoTickets();
    twoProviders();
  });

  it("says no ticket started yet, and ends at SIGINT having started nothing and left no claim", async () => {
    const w = waitingTerminal();
    const noAgent = () => {
      throw new Error("started");
    };
    const first = run(
      opts([], { terminal: w.terminal, providerRefusal: () => undefined, agent: noAgent }),
    );
    await w.asked;
    await expect(run(opts([], { dryRun: true }))).rejects.toThrow(/no ticket started yet/);
    await expect(run(opts([]))).rejects.toThrow(/no ticket started yet/);
    process.emit("SIGINT");
    const result = await first;
    expect(result.results).toEqual([]);
    expect(w.closed()).toBe(true);
    expect(existsSync(claimPath())).toBe(false);
    expect(git(dir, "branch", "--list", "sandcastle/*")).toBe("");
  });

  it("is ended by `isengard stop`, which finds it from the claim", async () => {
    const w = waitingTerminal();
    const first = run(opts([], { terminal: w.terminal, providerRefusal: () => undefined }));
    await w.asked;
    const real = process.kill.bind(process);
    const signalled: number[] = [];
    process.kill = ((pid: number, signal?: string | number) => {
      if (signal !== "SIGINT") return real(pid, signal);
      signalled.push(pid);
      return process.emit("SIGINT");
    }) as typeof process.kill;
    try {
      expect(await stop({ cwd: dir, log: noop })).toEqual({ pid: process.pid, target: "session" });
    } finally {
      process.kill = real;
    }
    await first;
    expect(signalled).toEqual([process.pid]);
    expect(existsSync(claimPath())).toBe(false);
  });
});
