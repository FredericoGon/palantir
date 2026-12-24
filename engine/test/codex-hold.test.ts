import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CODEX_HOLD_FILE,
  CODEX_HOLD_SCHEMA_VERSION,
  codexHoldHolder,
  codexHoldPath,
  describeCodexHold,
  holdCodex,
  isOwnCodexHold,
  tryHoldCodex,
  type CodexHold,
} from "../src/adapters/codex-hold.ts";
import type { ProcessCheck } from "../src/core/claim.ts";

let dir: string;
let savedHome: string | undefined;
const children: ChildProcess[] = [];

const holdModule = new URL("../src/adapters/codex-hold.ts", import.meta.url).href;

const fakeProcesses = (
  inspect: ProcessCheck["inspect"],
  self: ReturnType<ProcessCheck["self"]> = { pid: 99, start: "mine" },
): ProcessCheck => ({
  inspect,
  self: () => self,
});

const deadPid = async (): Promise<number> => {
  const child = spawn(process.execPath, ["-e", "0"], { stdio: "ignore" });
  await new Promise((r) => child.once("exit", r));
  return child.pid ?? 0;
};

function holdRacer(go: string): { result: Promise<string>; child: ChildProcess } {
  const script = `
    import { existsSync } from "node:fs";
    import { tryHoldCodex } from ${JSON.stringify(holdModule)};
    while (!existsSync(${JSON.stringify(go)})) await new Promise((r) => setTimeout(r, 2));
    const r = tryHoldCodex({ kind: "work", project: "project-a", ticket: "f/03" });
    console.log(r.taken ? (r.tookOver ? "won-takeover" : "won") : "lost");
    setInterval(() => undefined, 1000);
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, ISENGARD_HOME: dir },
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

beforeEach(() => {
  savedHome = process.env.ISENGARD_HOME;
  dir = mkdtempSync(join(tmpdir(), "isengard-codex-hold-"));
  process.env.ISENGARD_HOME = dir;
});

afterEach(() => {
  for (const c of children.splice(0)) c.kill("SIGKILL");
  if (savedHome === undefined) delete process.env.ISENGARD_HOME;
  else process.env.ISENGARD_HOME = savedHome;
  rmSync(dir, { recursive: true, force: true });
});

describe("codex hold storage and metadata", () => {
  it("stores the hold in Isengard's home outside the codex sign-in folder with basename only", () => {
    const handle = holdCodex({ kind: "work", project: "/tmp/projects/project-a", ticket: "f/03" });
    try {
      expect(codexHoldPath()).toBe(join(dir, CODEX_HOLD_FILE));
      expect(dirname(codexHoldPath())).toBe(dir);
      expect(existsSync(join(dir, "codex"))).toBe(false);
      const raw = JSON.parse(readFileSync(codexHoldPath(), "utf8")) as Record<string, unknown>;
      expect(raw).toMatchObject({
        schemaVersion: CODEX_HOLD_SCHEMA_VERSION,
        pid: process.pid,
        kind: "work",
        project: "project-a",
        ticket: "f/03",
      });
      expect(Object.keys(raw).sort()).toEqual([
        "claimedAt",
        "kind",
        "pid",
        "processStart",
        "project",
        "schemaVersion",
        "ticket",
      ]);
      expect(codexHoldHolder()?.kind).toBe("work");
      expect(isOwnCodexHold(handle.hold)).toBe(true);
    } finally {
      handle.release();
    }
    expect(existsSync(codexHoldPath())).toBe(false);
  });

  it("distinguishes live quota readings from ticket work and login holds", () => {
    const quota = holdCodex({ kind: "quota" });
    try {
      const holder = codexHoldHolder();
      expect(holder?.kind).toBe("quota");
      expect(holder?.project).toBeUndefined();
      expect(holder?.ticket).toBeUndefined();
      const blocked = tryHoldCodex({ kind: "work", project: "project-a", ticket: "f/03" });
      expect(blocked.taken).toBe(false);
      if (!blocked.taken) {
        expect(blocked.holder.kind).toBe("quota");
        expect(blocked.refusal).toContain("quota reading");
      }
    } finally {
      quota.release();
    }
  });
});

describe("codex hold refusal wording", () => {
  const base: Omit<CodexHold, "kind"> = {
    schemaVersion: CODEX_HOLD_SCHEMA_VERSION,
    pid: 42,
    processStart: "t1",
    claimedAt: "2026-12-24T12:00:00.000Z",
  };

  it("describes work, plan, quota, login and remove holders", () => {
    expect(describeCodexHold({ ...base, kind: "work", project: "project-a", ticket: "03" })).toBe(
      "Codex is in use by project-a (ticket 03).",
    );
    expect(
      describeCodexHold({ ...base, kind: "work", project: "project-a", ticket: "f/plan" }),
    ).toBe("Codex is in use by project-a (f/plan).");
    expect(describeCodexHold({ ...base, kind: "work", project: "project-a" })).toBe(
      "Codex is in use by project-a.",
    );
    expect(describeCodexHold({ ...base, kind: "quota" })).toBe(
      "Codex is in use by a quota reading (pid 42).",
    );
    expect(describeCodexHold({ ...base, kind: "login" })).toBe(
      "Codex is in use by `isengard login codex` (pid 42).",
    );
    expect(describeCodexHold({ ...base, kind: "remove" })).toBe(
      "Codex is in use by `isengard login codex --remove` (pid 42).",
    );
  });
});

describe("codex hold staleness and takeover", () => {
  it("takes over a hold from a dead process, reused pid or corrupt file", async () => {
    writeFileSync(
      codexHoldPath(),
      JSON.stringify({
        schemaVersion: CODEX_HOLD_SCHEMA_VERSION,
        pid: await deadPid(),
        processStart: "old",
        claimedAt: "2026-12-24T09:00:00.000Z",
        kind: "work",
        project: "project-a",
        ticket: "f/01",
      }),
    );
    const taken = tryHoldCodex({ kind: "login" });
    expect(taken.taken).toBe(true);
    if (taken.taken) {
      expect(taken.tookOver).toBe(true);
      taken.handle.release();
    }

    writeFileSync(
      codexHoldPath(),
      JSON.stringify({
        schemaVersion: CODEX_HOLD_SCHEMA_VERSION,
        pid: 10,
        processStart: "old-boot",
        claimedAt: "2026-12-24T09:00:00.000Z",
        kind: "work",
        project: "project-a",
        ticket: "f/02",
      }),
    );
    const reused = tryHoldCodex(
      { kind: "login" },
      { processes: fakeProcesses(() => ({ state: "alive", start: "new-boot" })) },
    );
    expect(reused.taken).toBe(true);
    if (reused.taken) reused.handle.release();

    writeFileSync(codexHoldPath(), "not-json");
    const corrupt = tryHoldCodex({ kind: "remove" });
    expect(corrupt.taken).toBe(true);
    if (corrupt.taken) corrupt.handle.release();
  });
});

describe("codex hold release and contention", () => {
  it("refuses while a live hold exists and never removes another process's hold", () => {
    const processes = fakeProcesses(() => ({ state: "alive", start: "other" }), {
      pid: 99,
      start: "mine",
    });
    const first = tryHoldCodex(
      { kind: "login" },
      { processes, now: () => new Date("2026-12-24T10:00:00Z") },
    );
    expect(first.taken).toBe(true);
    writeFileSync(
      codexHoldPath(),
      JSON.stringify({
        schemaVersion: CODEX_HOLD_SCHEMA_VERSION,
        pid: 55,
        processStart: "other",
        claimedAt: "2026-12-24T10:01:00.000Z",
        kind: "work",
        project: "project-b",
        ticket: "f/04",
      }),
    );
    if (first.taken) first.handle.release();
    const still = codexHoldHolder(processes);
    if (!still) throw new Error("expected live hold to remain");
    expect(still.pid).toBe(55);
    expect(still.project).toBe("project-b");
    expect(isOwnCodexHold(still, processes)).toBe(false);
  });

  it("lets exactly one of several simultaneous processes take a free or stale hold", async () => {
    const go = join(dir, "go");
    const racers = Array.from({ length: 5 }, () => holdRacer(go));
    await new Promise((r) => setTimeout(r, 400));
    writeFileSync(go, "");
    const results = await Promise.all(racers.map((r) => r.result));
    expect(results.filter((r) => r === "won")).toHaveLength(1);
    expect(results.filter((r) => r === "lost")).toHaveLength(4);
  }, 30_000);
});
