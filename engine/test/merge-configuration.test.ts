import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { answer } from "../src/answer.ts";
import { ChoiceError } from "../src/choice.ts";
import { merge } from "../src/merge.ts";
import { run } from "../src/session.ts";
import { watch } from "../src/watch.ts";
import {
  appendRecord,
  latestTicketProvider,
  RECORD_SCHEMA_VERSION,
  UNKNOWN_TOKENS,
} from "../src/records.ts";
import type { Publisher } from "../src/publisher.ts";
import {
  CODEX_ENTRY,
  holderNow,
  holdForOtherProject,
  leaveStaleHold,
  OTHER_REFUSAL,
  restoreIsengardHome,
  useScratchIsengardHome,
} from "./codex-hold-fixture.ts";
import { claimHolder } from "../src/adapters/project-claim.ts";
import type { ProviderQuota } from "../src/quota.ts";
import { formatLocalDateTime } from "../src/core/quota.ts";
import {
  FAILS_ON_RESOLUTION,
  FIX_CHECK,
  LOW_QUOTA,
  MERGE,
  MERGER_ASKS,
  NO_AGENT,
  NO_FINDINGS,
  QUOTA_NOW,
  REFUSING,
  RESOLVE_CONFLICT,
  SPEC,
  TICKET,
  dir,
  fakeMerger,
  fakePublisher,
  go,
  hasRecords,
  loggedRecords,
  moveBase,
  moveBaseOnRemote,
  pushBranch,
  pushPlan,
  quiet,
  records,
  remoteHead,
  sandboxWithClose,
  ticketText,
  type MergerStep,
  useScratchHome,
  writeConfig,
  useMergeFixture,
  conflictOn,
  RESERVE_PRIMARY,
  mergerRunProviders,
  choiceLines,
  CODEX_LOW,
  CODEX_FIRST,
  onGivenProvider,
  UNKNOWN_QUOTA,
  lateMergerOn,
} from "./merge-fixture.ts";

useMergeFixture();

/** Options for a command on a project whose primary is Codex, noting for each agent command its provider and who held Codex. */
function onCodex(
  publisher: Publisher,
  work: MergerStep,
  seen: unknown[][] = [],
  lines: string[] = [],
) {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify({ providers: [CODEX_ENTRY] }));
  const merger = fakeMerger(work, NO_FINDINGS);
  const note = (line: string): void => {
    lines.push(line);
  };
  return {
    cwd: dir,
    publisher,
    log: note,
    warn: note,
    sandbox: noSandbox(),
    agent: (role: string, settings: { provider: string }): AgentProvider => {
      const agent = merger(role);
      return {
        ...agent,
        name: settings.provider,
        buildPrintCommand: (options) => {
          seen.push([settings.provider, holderNow()]);
          return agent.buildPrintCommand(options);
        },
      };
    },
  };
}

/** Merges f/01 with Codex as the primary provider. */
const mergeOnCodex = (publisher: Publisher, work: MergerStep, seen: unknown[][] = []) =>
  merge({ ...onCodex(publisher, work, seen), ticket: "f/01" });

describe("isengard merge on Codex: the hold", () => {
  let savedHome: string | undefined;
  beforeEach(() => {
    savedHome = useScratchIsengardHome();
  });
  afterEach(() => {
    restoreIsengardHome(savedHome);
  });
  const own = () => ["codex", [dir.split("/").at(-1), "f/01", true]];

  it("runs the merger on Codex when it is primary, holding it through the merger and its retro, then frees it", async () => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    const seen: unknown[][] = [];
    const result = await mergeOnCodex(fakePublisher().publisher, { shell: MERGE }, seen);
    expect(result.outcome).toBe("merged");
    expect(seen).toEqual([own(), own()]);
    expect(holderNow()).toBeUndefined();
  });

  it("is refused at once while another project holds Codex, starting nothing", async () => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    const before = remoteHead();
    const seen: unknown[][] = [];
    const other = holdForOtherProject();
    try {
      await expect(mergeOnCodex(fakePublisher().publisher, { shell: MERGE }, seen)).rejects.toThrow(
        OTHER_REFUSAL,
      );
    } finally {
      other.release();
    }
    expect(seen).toEqual([]);
    expect(hasRecords()).toBe(false);
    expect(remoteHead()).toBe(before);
  });

  it("merges an up-to-date branch, which needs no agent, while another project holds Codex", async () => {
    pushBranch();
    const other = holdForOtherProject();
    try {
      const { merges, publisher } = fakePublisher();
      expect((await mergeOnCodex(publisher, { shell: MERGE })).outcome).toBe("merged");
      expect(merges).toHaveLength(1);
    } finally {
      other.release();
    }
  });

  it("frees Codex when the merger fails, and takes over a crashed holder's hold", async () => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    const failed = await mergeOnCodex(fakePublisher().publisher, { shell: "true", fail: true });
    expect(failed.outcome).toBe("not-merged");
    expect(holderNow()).toBeUndefined();
    await leaveStaleHold();
    const seen: unknown[][] = [];
    const merged = await mergeOnCodex(fakePublisher().publisher, { shell: MERGE }, seen);
    expect(merged.outcome).toBe("merged");
    expect(seen.at(0)).toEqual(own());
    expect(holderNow()).toBeUndefined();
  });
});

describe("resuming a merger's Question on Codex: the hold", () => {
  let savedHome: string | undefined;
  beforeEach(async () => {
    savedHome = useScratchIsengardHome();
    pushBranch();
    moveBase("base.txt", "base moved\n");
    expect((await mergeOnCodex(fakePublisher().publisher, { shell: MERGER_ASKS })).outcome).toBe(
      "asked",
    );
  });
  afterEach(() => {
    restoreIsengardHome(savedHome);
  });
  const own = () => ["codex", [dir.split("/").at(-1), "f/01", true]];
  const resuming = (seen: unknown[][], lines: string[] = []) =>
    onCodex(fakePublisher().publisher, { shell: MERGE }, seen, lines);
  const answered = () =>
    answer({ ...resuming([]), ticket: "f/01", text: "Keep both.", noResume: true });

  it("is handed from the answer to the merge, which doesn't refuse itself", async () => {
    const seen: unknown[][] = [];
    const result = await answer({ ...resuming(seen), ticket: "f/01", text: "Keep both." });
    expect(result.resumed).toBe(true);
    expect(seen).toEqual([own(), own()]);
    expect(records().at(-1)).toMatchObject({
      kind: "ticket",
      outcome: "look-again",
      startedBy: "answer",
    });
    expect(holderNow()).toBeUndefined();
  });

  it("refuses the named ticket and skips it in a session while another project holds Codex, then resumes it", async () => {
    await answered();
    const seen: unknown[][] = [];
    const lines: string[] = [];
    const other = holdForOtherProject();
    try {
      await expect(run({ ...resuming(seen), dryRun: false, ticket: "f/01" })).rejects.toThrow(
        OTHER_REFUSAL,
      );
      const session = await run({ ...resuming(seen, lines), dryRun: false });
      expect(session.skipped.map((s) => [s.ticket.id, s.reason])).toEqual([
        ["f/01", OTHER_REFUSAL],
      ]);
    } finally {
      other.release();
    }
    expect(seen).toEqual([]);
    expect(lines).toContain(`Skipping ${TICKET}: ${OTHER_REFUSAL}`);
    expect(lines.join("\n")).not.toContain("failed");
    await run({ ...resuming(seen), dryRun: false });
    expect(seen).toEqual([own(), own()]);
    expect(holderNow()).toBeUndefined();
  });

  it("is skipped by a watch without using up its daily cap, and tried again at the next check", async () => {
    await answered();
    moveBase(
      ".scratch/f/issues/02-second.md",
      ticketText("ready-for-agent").replace("01: First", "02: Second"),
    );
    const seen: unknown[][] = [];
    const lines: string[] = [];
    const other = holdForOtherProject();
    const firstCheck: string[] = [];
    const sleep = (): Promise<void> => {
      firstCheck.push(...lines);
      other.release();
      return Promise.resolve();
    };
    await watch({ ...resuming(seen, lines), maxChecks: 2, maxTicketsPerDay: 1, sleep });
    expect(firstCheck).toContain(`Skipping ${TICKET}: ${OTHER_REFUSAL}`);
    expect(firstCheck).toContain(`Skipping .scratch/f/issues/02-second.md: ${OTHER_REFUSAL}`);
    expect(firstCheck.join("\n")).not.toContain("daily cap");
    expect(seen).toEqual([own(), own()]);
    expect(records().at(-1)).toMatchObject({ kind: "ticket", ticket: "f/01", startedBy: "watch" });
  });
});

/** Each way into the merger: a conflicting ticket, a behind ticket, and a plan that conflicts. */
const MERGER_ROUTES: [string, () => void, string][] = [
  ["a conflicting ticket", () => (pushBranch(), moveBase("work.txt", "base version\n")), "f/01"],
  [
    "a behind ticket with no check",
    () => (pushBranch(), moveBase("base.txt", "base moved\n")),
    "f/01",
  ],
  ["a plan that conflicts", () => (pushPlan(), moveBase(SPEC, "# Base spec\n")), "f/plan"],
];

describe("isengard merge refuses up front a merge that needs the merger", () => {
  let restoreHome: () => void;
  beforeEach(() => {
    restoreHome = useScratchHome();
  });
  afterEach(() => {
    restoreHome();
  });
  const goRefused = (ticket: string, extra: Partial<Parameters<typeof merge>[0]>) =>
    merge({
      cwd: dir,
      ticket,
      publisher: fakePublisher().publisher,
      log: quiet,
      warn: quiet,
      agent: NO_AGENT,
      ...extra,
    });

  it.each(MERGER_ROUTES)(
    "refuses %s when the provider can't run, with no record",
    async (_, setUp, ticket) => {
      setUp();
      await expect(goRefused(ticket, { providerRefusal: REFUSING })).rejects.toThrow(
        /can't run here/,
      );
      expect(hasRecords()).toBe(false);
    },
  );

  it.each(MERGER_ROUTES)(
    "refuses %s when the quota is low, with no record",
    async (_, setUp, ticket) => {
      setUp();
      await expect(goRefused(ticket, { readQuota: LOW_QUOTA, now: QUOTA_NOW })).rejects.toThrow(
        /at 1% \(minimum 10%\)/,
      );
      expect(hasRecords()).toBe(false);
    },
  );

  it("runs the merger with a low quota and --ignore-quota", async () => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    const result = await go(fakePublisher().publisher, {
      agent: fakeMerger({ shell: MERGE }, NO_FINDINGS),
      sandbox: noSandbox(),
      readQuota: LOW_QUOTA,
      now: QUOTA_NOW,
      ignoreQuota: true,
    });
    expect(result.outcome).toBe("merged");
    expect(loggedRecords().find((r) => r.kind === "run")).toMatchObject({ role: "merger" });
  });
});

describe("isengard merge refuses up front an answered Question of the merger", () => {
  let restoreHome: () => void;
  beforeEach(async () => {
    restoreHome = useScratchHome();
    pushBranch();
    moveBase("base.txt", "base moved\n");
    const options = {
      agent: fakeMerger({ shell: MERGER_ASKS }, NO_FINDINGS),
      sandbox: noSandbox(),
    };
    expect((await go(fakePublisher().publisher, options)).outcome).toBe("asked");
    await answer({ cwd: dir, ticket: "f/01", text: "Go on.", noResume: true, log: quiet });
  });
  afterEach(() => {
    restoreHome();
  });
  const recordCount = () => loggedRecords().length;

  it("when the provider can't run, adding no record", async () => {
    const count = recordCount();
    await expect(
      go(fakePublisher().publisher, { agent: NO_AGENT, providerRefusal: REFUSING }),
    ).rejects.toThrow(/can't run here/);
    expect(recordCount()).toBe(count);
  });

  it("when the quota is low, adding no record", async () => {
    const count = recordCount();
    const extra = { agent: NO_AGENT, readQuota: LOW_QUOTA, now: QUOTA_NOW };
    await expect(go(fakePublisher().publisher, extra)).rejects.toThrow(/at 1% \(minimum 10%\)/);
    expect(recordCount()).toBe(count);
  });
});

const COPILOT_ENTRY = {
  name: "copilot",
  agents: { implementer: { model: "m" }, reviewer: { model: "m" } },
};

describe("isengard merge chooses the merger's provider: reserve", () => {
  let restoreHome: () => void;
  beforeEach(() => {
    restoreHome = useScratchHome();
  });
  afterEach(() => {
    restoreHome();
  });

  it("leaves a reserve primary alone when another provider can run, and says why", async () => {
    const { seen, lines, extra } = conflictOn(RESERVE_PRIMARY);
    const result = await go(fakePublisher().publisher, extra);
    expect(result.outcome).toBe("look-again");
    expect(seen).toEqual(["antigravity"]);
    expect(mergerRunProviders()).toEqual(["antigravity"]);
    expect(choiceLines(lines)).toEqual(["The merger runs on antigravity: next in turn."]);
  });

  it("takes the reserve provider last, naming each provider passed over", async () => {
    const { seen, lines, extra } = conflictOn([
      { name: "claude-code", reserve: true },
      CODEX_ENTRY,
    ]);
    const result = await go(fakePublisher().publisher, { ...extra, readQuota: CODEX_LOW });
    expect(result.outcome).toBe("look-again");
    expect(seen).toEqual(["claude-code"]);
    expect(choiceLines(lines)).toHaveLength(1);
    expect(choiceLines(lines).at(0)).toMatch(
      /^The merger runs on claude-code \(reserve\): codex's 5-hour is at 1% \(minimum 10%\), resets .+\.$/,
    );
  });

  it("rotates after the latest ticket's provider, and the merger's run does not move the turn", async () => {
    const { seen, lines, extra } = conflictOn([{ name: "claude-code" }, { name: "antigravity" }]);
    appendRecord(dir, {
      schemaVersion: RECORD_SCHEMA_VERSION,
      kind: "run",
      session: "s-other",
      project: "p",
      ticket: "f/02",
      ticketPath: ".scratch/f/issues/02-second.md",
      branch: "sandcastle/f/02-second",
      role: "implementer",
      roleHash: "h",
      provider: "claude-code",
      model: "opus",
      startedAt: QUOTA_NOW().toISOString(),
      endedAt: QUOTA_NOW().toISOString(),
      outcome: "committed",
      start: "new",
      tokens: UNKNOWN_TOKENS,
      commits: ["abc"],
      retro: {
        outcome: "skipped",
        reason: "test",
        tokens: UNKNOWN_TOKENS,
        commits: [],
        findings: [],
      },
    });
    await go(fakePublisher().publisher, extra);
    expect(seen).toEqual(["antigravity"]);
    expect(choiceLines(lines)).toEqual(["The merger runs on antigravity: next in turn."]);
    expect(latestTicketProvider(dir)).toBe("claude-code");
  });
});

describe("isengard merge chooses the merger's provider: passing over", () => {
  let restoreHome: () => void;
  beforeEach(() => {
    restoreHome = useScratchHome();
  });
  afterEach(() => {
    restoreHome();
  });

  it("passes over a provider that is low for the merger's model, with no reserve; an unknown quota is enough", async () => {
    const { seen, lines, extra } = conflictOn(CODEX_FIRST);
    const result = await go(fakePublisher().publisher, { ...extra, readQuota: CODEX_LOW });
    expect(result.outcome).toBe("look-again");
    expect(seen).toEqual(["claude-code"]);
    expect(mergerRunProviders()).toEqual(["claude-code"]);
    expect(choiceLines(lines).at(0)).toMatch(
      /^The merger runs on claude-code: codex's 5-hour is at 1% \(minimum 10%\), resets /,
    );
  });

  it("passes over a provider that is not signed in", async () => {
    const { seen, lines, extra } = conflictOn(CODEX_FIRST);
    const providerRefusal = (provider: string) =>
      provider === "codex" ? "Codex is not signed in" : undefined;
    await go(fakePublisher().publisher, { ...extra, providerRefusal });
    expect(seen).toEqual(["claude-code"]);
    expect(choiceLines(lines)).toEqual(["The merger runs on claude-code: Codex is not signed in."]);
  });

  it("passes over Codex held by another project", async () => {
    const { seen, lines, extra } = conflictOn(CODEX_FIRST);
    const other = holdForOtherProject();
    try {
      await go(fakePublisher().publisher, extra);
    } finally {
      other.release();
    }
    expect(seen).toEqual(["claude-code"]);
    expect(choiceLines(lines)).toEqual([`The merger runs on claude-code: ${OTHER_REFUSAL}`]);
  });

  it("passes over a provider with no model for the merger", async () => {
    const { seen, lines, extra } = conflictOn([
      { name: "claude-code", reserve: true },
      COPILOT_ENTRY,
    ]);
    await go(fakePublisher().publisher, extra);
    expect(seen).toEqual(["claude-code"]);
    expect(choiceLines(lines)).toEqual([
      "The merger runs on claude-code (reserve): copilot has no model for the merger.",
    ]);
  });
});

describe("isengard merge chooses the merger's provider: none can run", () => {
  let restoreHome: () => void;
  beforeEach(() => {
    restoreHome = useScratchHome();
  });
  afterEach(() => {
    restoreHome();
  });

  it("refuses before anything starts, with each provider's reason and the first reset", async () => {
    const { seen, extra } = conflictOn(CODEX_FIRST);
    const refused = go(fakePublisher().publisher, { ...extra, readQuota: LOW_QUOTA });
    const reset = formatLocalDateTime("2026-12-24T18:00:00.000Z");
    await expect(refused).rejects.toThrow(
      `No provider can run the merger: codex's 5-hour is at 1% (minimum 10%), resets ${reset}; claude-code's 5-hour is at 1% (minimum 10%), resets ${reset}. The first reset is ${reset}.`,
    );
    expect(seen).toEqual([]);
    expect(hasRecords()).toBe(false);
    expect(claimHolder(dir)).toBeUndefined();
  });

  it("leaves the reset out when none is known", async () => {
    const { extra } = conflictOn(CODEX_FIRST);
    const refused = go(fakePublisher().publisher, {
      ...extra,
      providerRefusal: (provider: string) => `${provider} is not signed in`,
    });
    await expect(refused).rejects.toThrow(
      /^No provider can run the merger: codex is not signed in; claude-code is not signed in\.$/,
    );
  });

  it("starts with --ignore-quota on the first provider whose only obstacle is a low quota", async () => {
    const { seen, lines, extra } = conflictOn(CODEX_FIRST);
    const providerRefusal = (provider: string) =>
      provider === "codex" ? "Codex is not signed in" : undefined;
    const result = await go(fakePublisher().publisher, {
      ...extra,
      providerRefusal,
      readQuota: LOW_QUOTA,
      ignoreQuota: true,
    });
    expect(result.outcome).toBe("look-again");
    expect(seen).toEqual(["claude-code"]);
    expect(choiceLines(lines)).toEqual(["The merger runs on claude-code: Codex is not signed in."]);
  });
});

describe("isengard merge chooses the merger's provider once", () => {
  let restoreHome: () => void;
  beforeEach(() => {
    restoreHome = useScratchHome();
  });
  afterEach(() => {
    restoreHome();
  });

  it("runs the check fix-up after a resolved conflict on the provider the merger was given", async () => {
    const { seen, lines, extra } = conflictOn(RESERVE_PRIMARY);
    writeConfig({ sandbox: "bwrap", providers: RESERVE_PRIMARY, check: [FAILS_ON_RESOLUTION] });
    const agent = onGivenProvider(seen, [RESOLVE_CONFLICT, FIX_CHECK]);
    const result = await go(fakePublisher().publisher, { ...extra, agent });
    expect(result.outcome).toBe("look-again");
    expect(seen).toEqual(["antigravity", "antigravity"]);
    expect(mergerRunProviders()).toEqual(["antigravity", "antigravity"]);
    expect(choiceLines(lines)).toHaveLength(1);
  });

  it("continues a resumed Question on its provider, checking only that one and logging no choice", async () => {
    const { seen, extra } = conflictOn(RESERVE_PRIMARY);
    expect(
      (
        await go(fakePublisher().publisher, {
          ...extra,
          agent: onGivenProvider(seen, [MERGER_ASKS]),
        })
      ).outcome,
    ).toBe("asked");
    const lines: string[] = [];
    const result = await answer({
      sandbox: noSandbox(),
      now: QUOTA_NOW,
      readQuota: UNKNOWN_QUOTA,
      warn: quiet,
      cwd: dir,
      ticket: "f/01",
      text: "Keep both.",
      publisher: fakePublisher().publisher,
      agent: onGivenProvider(seen, [RESOLVE_CONFLICT]),
      providerRefusal: (provider: string) =>
        provider === "claude-code" ? "claude-code can't run here" : undefined,
      log: (line: string) => {
        lines.push(line);
      },
    });
    expect(result.resumed).toBe(true);
    expect(seen).toEqual(["antigravity", "antigravity"]);
    expect(mergerRunProviders()).toEqual(["antigravity", "antigravity"]);
    expect(choiceLines(lines)).toEqual([]);
  });
});

/** A sandbox that moves the base on origin so that it conflicts with the branch when the `n`th sandbox closes. */
const conflictOnClose = (n: number) => {
  let closes = 0;
  return sandboxWithClose(() => {
    closes++;
    if (closes === n) moveBaseOnRemote("work.txt", "conflicting base\n");
  });
};

describe("isengard merge keeps the merger's provider when it starts over", () => {
  let restoreHome: () => void;
  let flags = "";
  let flaky = "";
  beforeEach(() => {
    restoreHome = useScratchHome();
    flaky = mkdtempSync(join(tmpdir(), "isengard-merge-flaky-late-"));
  });
  afterEach(() => {
    restoreHome();
    rmSync(flags, { recursive: true, force: true });
    rmSync(flaky, { recursive: true, force: true });
  });

  it("runs a merger needed again after the base moved on the provider chosen before", async () => {
    const late = lateMergerOn(
      RESERVE_PRIMARY,
      `test -f '${flaky}/ran' || { touch '${flaky}/ran'; exit 1; }`,
      ["true", RESOLVE_CONFLICT],
    );
    flags = late.flags;
    const result = await go(fakePublisher().publisher, {
      ...late.extra,
      sandbox: conflictOnClose(4),
    });
    expect(result.outcome).toBe("look-again");
    expect(late.seen).toEqual(["antigravity", "antigravity"]);
    expect(mergerRunProviders()).toEqual(["antigravity", "antigravity"]);
    expect(choiceLines(late.lines)).toEqual(["The merger runs on antigravity: next in turn."]);
  });

  it("ends not-merged when that provider can no longer run, moving to no other", async () => {
    const late = lateMergerOn(
      RESERVE_PRIMARY,
      `test -f '${flaky}/ran' || { touch '${flaky}/ran'; exit 1; }`,
      ["true", RESOLVE_CONFLICT],
    );
    flags = late.flags;
    const before = remoteHead();
    const providerRefusal = (provider: string) =>
      late.seen.length > 0 && provider === "antigravity" ? "antigravity can't run here" : undefined;
    const { merges, publisher } = fakePublisher();
    const result = await go(publisher, {
      ...late.extra,
      providerRefusal,
      sandbox: conflictOnClose(4),
    });
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toContain("antigravity can't run here");
    expect(late.seen).toEqual(["antigravity"]);
    expect(merges).toEqual([]);
    expect(remoteHead()).toBe(before);
    expect(choiceLines(late.lines)).toHaveLength(1);
  });
});

const namedLines = (lines: string[]) => lines.filter((l) => l.includes("--provider"));

const NO_QUOTA_READ = (): ProviderQuota => {
  throw new Error("no quota read expected");
};

describe("isengard merge --provider names the merger's provider", () => {
  let restoreHome: () => void;
  beforeEach(() => {
    restoreHome = useScratchHome();
  });
  afterEach(() => {
    restoreHome();
  });

  it("runs the merger on the named provider, not the one next in turn, and says so", async () => {
    const { seen, lines, extra } = conflictOn(CODEX_FIRST);
    const result = await go(fakePublisher().publisher, { ...extra, provider: "claude-code" });
    expect(result.outcome).toBe("look-again");
    expect(seen).toEqual(["claude-code"]);
    expect(mergerRunProviders()).toEqual(["claude-code"]);
    expect(choiceLines(lines)).toEqual(["The merger runs on claude-code, as --provider names."]);
  });

  it("runs the merger on a named reserve provider", async () => {
    const { seen, lines, extra } = conflictOn(RESERVE_PRIMARY);
    const result = await go(fakePublisher().publisher, { ...extra, provider: "claude-code" });
    expect(result.outcome).toBe("look-again");
    expect(seen).toEqual(["claude-code"]);
    expect(choiceLines(lines)).toEqual(["The merger runs on claude-code, as --provider names."]);
  });

  it("works as without the flag when it names the only provider", async () => {
    const { seen, lines, extra } = conflictOn([{ name: "claude-code" }]);
    const result = await go(fakePublisher().publisher, { ...extra, provider: "claude-code" });
    expect(result.outcome).toBe("look-again");
    expect(seen).toEqual(["claude-code"]);
    expect(namedLines(lines)).toEqual([]);
  });
});

describe("isengard merge --provider refuses an unlisted name", () => {
  let restoreHome: () => void;
  beforeEach(() => {
    restoreHome = useScratchHome();
  });
  afterEach(() => {
    restoreHome();
  });

  it.each(["copilot", "alternate"])(
    "refuses %s with a ChoiceError before the claim or any record",
    async (name) => {
      const { seen, extra } = conflictOn(RESERVE_PRIMARY);
      const refused = go(fakePublisher().publisher, { ...extra, provider: name });
      await expect(refused).rejects.toBeInstanceOf(ChoiceError);
      await expect(refused).rejects.toThrow(
        `Unknown provider "${name}". Use one of: claude-code, antigravity.`,
      );
      expect(seen).toEqual([]);
      expect(hasRecords()).toBe(false);
      expect(claimHolder(dir)).toBeUndefined();
    },
  );

  it("refuses it for a merge that would need no agent too", async () => {
    pushBranch();
    writeConfig({ sandbox: "bwrap", providers: RESERVE_PRIMARY });
    const refused = go(fakePublisher().publisher, {
      agent: NO_AGENT,
      readQuota: NO_QUOTA_READ,
      now: QUOTA_NOW,
      sandbox: noSandbox(),
      provider: "codex",
    });
    await expect(refused).rejects.toBeInstanceOf(ChoiceError);
    expect(hasRecords()).toBe(false);
    expect(claimHolder(dir)).toBeUndefined();
  });
});

describe("isengard merge --provider never replaces the named provider", () => {
  let restoreHome: () => void;
  beforeEach(() => {
    restoreHome = useScratchHome();
  });
  afterEach(() => {
    restoreHome();
  });

  it("refuses a named provider that is low, with the reason and the reset, before anything starts", async () => {
    const { seen, extra } = conflictOn(CODEX_FIRST);
    const refused = go(fakePublisher().publisher, {
      ...extra,
      provider: "codex",
      readQuota: CODEX_LOW,
    });
    await expect(refused).rejects.toThrow(
      `codex's 5-hour is at 1% (minimum 10%), resets ${formatLocalDateTime("2026-12-24T18:00:00.000Z")}`,
    );
    expect(seen).toEqual([]);
    expect(hasRecords()).toBe(false);
  });

  it("starts a named provider that is only low with --ignore-quota", async () => {
    const { seen, extra } = conflictOn(CODEX_FIRST);
    const result = await go(fakePublisher().publisher, {
      ...extra,
      provider: "codex",
      readQuota: CODEX_LOW,
      ignoreQuota: true,
    });
    expect(result.outcome).toBe("look-again");
    expect(seen).toEqual(["codex"]);
  });

  it("refuses a named provider that is not signed in, even with --ignore-quota", async () => {
    const { seen, extra } = conflictOn(CODEX_FIRST);
    const providerRefusal = (provider: string) =>
      provider === "codex" ? "Codex is not signed in" : undefined;
    const refused = go(fakePublisher().publisher, {
      ...extra,
      providerRefusal,
      provider: "codex",
      ignoreQuota: true,
    });
    await expect(refused).rejects.toThrow("Codex is not signed in");
    expect(seen).toEqual([]);
  });

  it("refuses a named provider held by another project", async () => {
    const { seen, extra } = conflictOn(CODEX_FIRST);
    const other = holdForOtherProject();
    try {
      await expect(
        go(fakePublisher().publisher, { ...extra, provider: "codex" }),
      ).rejects.toThrow();
    } finally {
      other.release();
    }
    expect(seen).toEqual([]);
    expect(hasRecords()).toBe(false);
  });

  it("refuses a named provider with no model for the merger", async () => {
    const { seen, extra } = conflictOn([{ name: "claude-code" }, COPILOT_ENTRY]);
    await expect(go(fakePublisher().publisher, { ...extra, provider: "copilot" })).rejects.toThrow(
      "copilot has no model for the merger.",
    );
    expect(seen).toEqual([]);
  });
});

describe("isengard merge --provider with a resumed Question or no agent", () => {
  let restoreHome: () => void;
  beforeEach(() => {
    restoreHome = useScratchHome();
  });
  afterEach(() => {
    restoreHome();
  });

  it("continues a resumed merger on the provider that asked, saying --provider was not used", async () => {
    const { seen, lines, extra } = conflictOn(RESERVE_PRIMARY);
    expect(
      (
        await go(fakePublisher().publisher, {
          ...extra,
          agent: onGivenProvider(seen, [MERGER_ASKS]),
        })
      ).outcome,
    ).toBe("asked");
    await answer({
      cwd: dir,
      ticket: "f/01",
      text: "Keep both.",
      noResume: true,
      log: quiet,
      warn: quiet,
    });
    const asked = lines.length;
    const providerRefusal = (provider: string) =>
      provider === "claude-code" ? "claude-code can't run here" : undefined;
    const result = await go(fakePublisher().publisher, {
      ...extra,
      providerRefusal,
      agent: onGivenProvider(seen, [RESOLVE_CONFLICT]),
      provider: "claude-code",
    });
    expect(result.outcome).toBe("look-again");
    expect(seen).toEqual(["antigravity", "antigravity"]);
    expect(namedLines(lines.slice(asked))).toEqual([
      "Ignoring --provider claude-code: continuing the merger on antigravity.",
    ]);
    expect(choiceLines(lines.slice(asked))).toEqual([]);
  });

  it("reads no quota, checks no provider and prints no line about it when no agent is needed", async () => {
    pushBranch();
    writeConfig({ sandbox: "bwrap", providers: RESERVE_PRIMARY, check: ["true"] });
    const lines: string[] = [];
    const log = (line: string) => {
      lines.push(line);
    };
    const result = await go(fakePublisher().publisher, {
      agent: NO_AGENT,
      providerRefusal: REFUSING,
      readQuota: NO_QUOTA_READ,
      now: QUOTA_NOW,
      sandbox: noSandbox(),
      provider: "antigravity",
      log,
    });
    expect(result.outcome).toBe("merged");
    expect(namedLines(lines)).toEqual([]);
    expect(choiceLines(lines)).toEqual([]);
  });
});
