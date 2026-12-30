import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildAgent, withRunTotals } from "../src/agents.ts";
import { holdCodex } from "../src/adapters/codex-hold.ts";
import { parseCodexSessionUsage, subtractCodexUsage } from "../src/core/codex.ts";
import { codexHome, codexSessionsDir } from "../src/home.ts";
import { readQuotas } from "../src/quota.ts";
import { trialLimits, trialReadAt } from "./codex-quota-fixture.ts";

const FIXTURES = join(import.meta.dirname, "fixtures", "codex");
const SESSION_ID = "00000000-0000-4000-8000-000000000001";
const CODEX_SETTINGS = { provider: "codex", model: "gpt-6.2-sol", effort: "medium" } as const;

const fixtureLines = (name: string): string[] =>
  readFileSync(join(FIXTURES, name), "utf8").trim().split("\n");

const parseAll = (agent: AgentProvider, lines: readonly string[]) =>
  lines.flatMap((line) => agent.parseStreamLine(line));

const usageOf = (events: ReturnType<AgentProvider["parseStreamLine"]>) =>
  events.filter((event) => event.type === "usage");

const usageEvent = (inputTokens: number, cacheReadInputTokens: number, outputTokens: number) => ({
  type: "usage",
  usage: { inputTokens, cacheCreationInputTokens: 0, cacheReadInputTokens, outputTokens },
});

interface FakeSandbox {
  readonly files: Map<string, string>;
  readonly copies: string[][];
  readonly handle: Parameters<
    NonNullable<AgentProvider["sessionStorage"]>["captureToHost"]
  >[0]["handle"];
}

function fakeSandbox(initial: Record<string, string>, failOut = false): FakeSandbox {
  const files = new Map(Object.entries(initial));
  const copies: string[][] = [];
  const handle = {
    sandboxHomedir: "/home/dev",
    exec(command: string) {
      const match = /rollout-\*-([^\s"']+)/.exec(command);
      const suffix = match?.at(1);
      const found = [...files.keys()].find(
        (path) => suffix !== undefined && path.endsWith(`-${suffix}`),
      );
      return Promise.resolve({
        stdout: found === undefined ? "" : `${found}\n`,
        stderr: "",
        exitCode: found === undefined ? 1 : 0,
      });
    },
    copyFileOut(from: string, to: string) {
      copies.push(["out", from, to]);
      if (failOut) return Promise.reject(new Error("copy out failed"));
      const content = files.get(from);
      if (content === undefined) return Promise.reject(new Error(`missing in sandbox: ${from}`));
      mkdirSync(dirname(to), { recursive: true });
      writeFileSync(to, content);
      return Promise.resolve();
    },
    copyFileIn(from: string, to: string) {
      copies.push(["in", from, to]);
      files.set(to, readFileSync(from, "utf8"));
      return Promise.resolve();
    },
  };
  return { files, copies, handle: handle as unknown as FakeSandbox["handle"] };
}

describe("parseCodexSessionUsage and subtractCodexUsage", () => {
  it("reads the last total_token_usage from the trial session file, not last_token_usage", () => {
    const lines = fixtureLines("session.jsonl");
    // Lines 1..3 are the first turn (two model calls: last_token_usage is only the 2nd call, 13159/13001/29).
    expect(parseCodexSessionUsage(lines.slice(0, 3).join("\n"))).toEqual({
      inputTokens: 1770,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 24393,
      outputTokens: 95,
    });
    // All 4 lines include the resumed turn (total 39399 input, 37549 cached, 101 output).
    expect(parseCodexSessionUsage(lines.join("\n"))).toEqual({
      inputTokens: 1850,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 37549,
      outputTokens: 101,
    });
  });

  it("ignores malformed lines and token_count events with null info", () => {
    const nullInfo = JSON.stringify({
      type: "event_msg",
      payload: { type: "token_count", info: null },
    });
    const text = [fixtureLines("session.jsonl").slice(0, 3).join("\n"), "{broken", nullInfo].join(
      "\n",
    );
    expect(parseCodexSessionUsage(text)).toEqual({
      inputTokens: 1770,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 24393,
      outputTokens: 95,
    });
    expect(parseCodexSessionUsage(nullInfo)).toBeUndefined();
  });

  it("subtracts the session total before the run and leaves non-cumulative usage intact", () => {
    const before = {
      inputTokens: 1770,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 24393,
      outputTokens: 95,
    };
    const after = {
      inputTokens: 1850,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 37549,
      outputTokens: 101,
    };
    // 13236 input (80 uncached + 13156 cached) and 6 output.
    expect(subtractCodexUsage(after, before)).toEqual({
      inputTokens: 80,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 13156,
      outputTokens: 6,
    });
    const smaller = {
      inputTokens: 50,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
      outputTokens: 5,
    };
    expect(subtractCodexUsage(smaller, before)).toEqual(smaller);
  });
});

function makeEnvFixture() {
  let dir = "";
  const savedHome = process.env.ISENGARD_HOME;
  const savedUserHome = process.env.HOME;
  return {
    get dir(): string {
      return dir;
    },
    setup(): void {
      dir = mkdtempSync(join(tmpdir(), "isengard-codexsess-"));
      process.env.ISENGARD_HOME = join(dir, "home");
      process.env.HOME = join(dir, "developer");
      mkdirSync(process.env.HOME);
    },
    teardown(): void {
      if (savedHome === undefined) Reflect.deleteProperty(process.env, "ISENGARD_HOME");
      else process.env.ISENGARD_HOME = savedHome;
      if (savedUserHome === undefined) Reflect.deleteProperty(process.env, "HOME");
      else process.env.HOME = savedUserHome;
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function requireStorage(agent: AgentProvider): NonNullable<AgentProvider["sessionStorage"]> {
  const storage = agent.sessionStorage;
  if (storage === undefined) throw new Error("expected sessionStorage on Codex agent");
  return storage;
}

describe("Codex agent provider stream parsing", () => {
  const env = makeEnvFixture();
  beforeEach(() => {
    env.setup();
  });
  afterEach(() => {
    env.teardown();
  });

  it("records only the resumed turn's own tokens on a reused provider", () => {
    const agent = buildAgent("implementer", CODEX_SETTINGS);
    const first = parseAll(agent, fixtureLines("first-turn.jsonl"));
    expect(first.at(0)).toEqual({ type: "session_id", sessionId: SESSION_ID });
    expect(usageOf(first)).toEqual([usageEvent(1770, 24393, 95)]);

    const turn = withRunTotals(agent);
    const resumed = parseAll(turn.agent, fixtureLines("resumed-turn.jsonl"));
    // 13236 input (13156 cached + 80 uncached) and 6 output.
    expect(usageOf(resumed)).toEqual([usageEvent(80, 13156, 6)]);
    expect(turn.tokens()).toEqual({ input: 80, cacheRead: 13156, output: 6, cacheWrite: 0 });
    expect(turn.model()).toBeUndefined();
  });

  it("records only the resumed turn's own tokens on a fresh provider using the saved session file", () => {
    const file = join(
      codexSessionsDir(),
      "2026",
      "12",
      "24",
      `rollout-2026-12-24T15-13-45-${SESSION_ID}.jsonl`,
    );
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${fixtureLines("session.jsonl").slice(0, 3).join("\n")}\n`);

    const agent = buildAgent("implementer", CODEX_SETTINGS);
    agent.buildPrintCommand({
      prompt: "continue",
      dangerouslySkipPermissions: true,
      resumeSession: SESSION_ID,
    });
    const resumed = parseAll(agent, fixtureLines("resumed-turn.jsonl"));
    expect(usageOf(resumed)).toEqual([usageEvent(80, 13156, 6)]);
  });
});

const SESSION_REL = join("2026", "12", "24", `rollout-2026-12-24T15-13-45-${SESSION_ID}.jsonl`);
const turn1SessionText = (): string => `${fixtureLines("session.jsonl").slice(0, 3).join("\n")}\n`;

describe("Codex agent provider session storage", () => {
  const env = makeEnvFixture();
  beforeEach(() => {
    env.setup();
  });
  afterEach(() => {
    env.teardown();
  });

  it("copies sessions to Isengard's home and back to CODEX_HOME/sessions, leaving ~/.codex untouched", async () => {
    const agent = buildAgent("implementer", CODEX_SETTINGS);
    const storage = requireStorage(agent);
    expect(agent.captureSessions).toBe(true);

    const sandboxFile = join(codexHome(), "sessions", SESSION_REL);
    const hostFile = join(codexSessionsDir(), SESSION_REL);

    const firstBox = fakeSandbox({ [sandboxFile]: turn1SessionText() });
    expect(await storage.existsOnHost("/host/repo", SESSION_ID)).toBe(false);
    await storage.captureToHost({
      hostCwd: "/host/repo",
      sandboxCwd: "/tmp/repo",
      sessionId: SESSION_ID,
      handle: firstBox.handle,
    });
    expect(existsSync(hostFile)).toBe(true);
    expect(readFileSync(hostFile, "utf8")).toContain("/host/repo");
    expect(await storage.existsOnHost("/host/repo", SESSION_ID)).toBe(true);
    expect(storage.hostSessionFilePath("/host/repo", SESSION_ID)).toBe(hostFile);
    expect(await storage.findByIdOnHost(SESSION_ID)).toEqual({
      path: hostFile,
      searchedRoot: codexSessionsDir(),
    });
    expect(existsSync(join(env.dir, "developer", ".codex"))).toBe(false);

    const secondBox = fakeSandbox({});
    await storage.resumeIntoSandbox({
      hostCwd: "/host/repo",
      sandboxCwd: "/sandbox/repo",
      sessionId: SESSION_ID,
      handle: secondBox.handle,
    });
    expect(secondBox.files.get(sandboxFile)).toContain("/sandbox/repo");
    expect(existsSync(join(env.dir, "developer", ".codex"))).toBe(false);
  });

  it("lets a failed copy out pass and leaves the session not resumable, dropping an earlier turn's file", async () => {
    const storage = requireStorage(buildAgent("implementer", CODEX_SETTINGS));
    const sandboxFile = join(codexHome(), "sessions", SESSION_REL);
    const sessionText = turn1SessionText();

    await storage.captureToHost({
      hostCwd: "/host/repo",
      sandboxCwd: "/tmp/repo",
      sessionId: SESSION_ID,
      handle: fakeSandbox({ [sandboxFile]: sessionText }).handle,
    });
    expect(await storage.existsOnHost("/host/repo", SESSION_ID)).toBe(true);

    await expect(
      storage.captureToHost({
        hostCwd: "/host/repo",
        sandboxCwd: "/tmp/repo",
        sessionId: SESSION_ID,
        handle: fakeSandbox({ [sandboxFile]: sessionText }, true).handle,
      }),
    ).resolves.toBeUndefined();
    expect(await storage.existsOnHost("/host/repo", SESSION_ID)).toBe(false);
    expect(storage.hostSessionFilePath("/host/repo", SESSION_ID)).toBeUndefined();
  });

  it("rejects session ids containing path separators or dot segments", async () => {
    const storage = requireStorage(buildAgent("implementer", CODEX_SETTINGS));
    for (const bad of ["", "../escape", "a/b", "a\\b"]) {
      expect(storage.hostSessionFilePath("/h", bad)).toBeUndefined();
      expect(await storage.existsOnHost("/h", bad)).toBe(false);
      expect((await storage.findByIdOnHost(bad)).path).toBeUndefined();
      await expect(
        storage.resumeIntoSandbox({
          hostCwd: "/h",
          sandboxCwd: "/s",
          sessionId: bad,
          handle: fakeSandbox({}).handle,
        }),
      ).rejects.toThrow();
    }
  });
});

it("saves the last rate_limits event when a role captures its real trial session", async () => {
  const env = makeEnvFixture();
  env.setup();
  const held = holdCodex({ kind: "login" });
  try {
    const storage = requireStorage(buildAgent("implementer", CODEX_SETTINGS));
    const sandboxFile = join(codexHome(), "sessions", SESSION_REL);
    const session = fixtureLines("session.jsonl").join("\n");
    await storage.captureToHost({
      hostCwd: "/host/repo",
      sandboxCwd: "/tmp/repo",
      sessionId: SESSION_ID,
      handle: fakeSandbox({ [sandboxFile]: session }).handle,
    });
    const report = await readQuotas(["codex"], trialReadAt);
    expect(report.quotas.at(0)?.limits).toEqual(
      trialLimits.map((limit) => ({ ...limit, readAt: "2026-12-24T15:14:34.945Z" })),
    );
  } finally {
    held.release();
    env.teardown();
  }
});
