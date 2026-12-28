import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { fix } from "../src/adapters/fix.ts";
import { readPackageCacheState } from "../src/adapters/package-cache.ts";
import { claimHolder } from "../src/adapters/project-claim.ts";
import { answer } from "../src/answer.ts";
import { PACKAGE_CACHE_PATH } from "../src/core/package-cache.ts";
import { run } from "../src/session.ts";
import { readStatus } from "../src/status.ts";
import { BASE_WORKTREE, watch } from "../src/watch.ts";
import {
  BRANCH,
  COMMIT,
  LOW_QUOTA,
  NOTE,
  TICKET,
  dir,
  fakeFixer,
  fakePublisher,
  git,
  hasRecords,
  lastTicket,
  noAgent,
  pushBranch,
  records,
  useFixFixture,
  writeConfig,
} from "./fix-fixture.ts";
import {
  BROKEN_FILL,
  CACHE_SETUP,
  STOP_FILL,
  cacheSandbox,
} from "./package-cache-command-fixture.ts";

useFixFixture();

function configure(overrides: object = {}) {
  writeConfig({
    sandbox: "bwrap",
    packageCache: true,
    setup: [CACHE_SETUP],
    retro: false,
    minQuotaPercent: 0,
    ...overrides,
  });
  writeFileSync(join(dir, ".gitignore"), ".sandcastle/\n");
  git(dir, "add", ".gitignore", ".isengard/config.json");
  git(dir, "commit", "-qm", "configure package cache");
  git(dir, "push", "-q", "origin", "main");
}

function options() {
  const logs: string[] = [];
  const log = (line: string) => {
    logs.push(line);
  };
  return {
    cwd: dir,
    publisher: fakePublisher().publisher,
    agent: fakeFixer({ work: `test -f setup-saw-copy && rm setup-saw-copy || exit 1; ${COMMIT}` }),
    providerRefusal: () => undefined,
    log,
    warn: log,
    logs,
  };
}

const state = () => readPackageCacheState(dir);
const ticket = "f/01";

it("fills before a fix starts activity and uses the copy during setup", async () => {
  configure();
  pushBranch();
  const opts = options();
  const result = await fix({
    ...opts,
    ticket,
    note: NOTE,
    log(line) {
      opts.log(line);
      if (!line.startsWith("Filling the package cache")) return;
      expect(claimHolder(dir)?.command).toBe("fix");
      expect(readStatus(dir)?.current).toBeNull();
      expect(git(dir, "branch", "--list", BRANCH)).toBe("");
      expect(hasRecords()).toBe(false);
    },
  });
  expect(result.outcome, result.reason ?? "").toBe("fixed");
  expect(state().active).toMatchObject({ archives: ["npm.tar"] });
  expect(cacheSandbox.mounts).toHaveLength(1);
});

it.each([false, true])("uses run's fill when a replacement fails: %s", async (replace) => {
  configure({ pipeline: ["implementer"] });
  const opts = options();
  const done = `test -f setup-saw-copy && rm setup-saw-copy || exit 1;
    perl -pi -e 's/ready-for-agent/done/' ${TICKET}; git commit -qam done`;
  const result = await run({
    ...opts,
    dryRun: false,
    agent: fakeFixer({ work: done }),
    publisher: {
      openPullRequest: ({ branch }) => {
        git(dir, "push", "origin", branch);
        return Promise.resolve("https://example.test/pull/7");
      },
    },
  });
  expect(result.results.at(0)?.outcome).toBe("done");
  const initial = state().active;
  expect(initial?.archives).toEqual(["npm.tar"]);
  if (replace) configure({ setup: [BROKEN_FILL, CACHE_SETUP] });
  const fixed = await fix({ ...opts, ticket, note: NOTE });
  expect(fixed.outcome, fixed.reason ?? "").toBe("fixed");
  expect(state().active).toEqual(initial);
  expect(opts.logs.filter((line) => line.startsWith("Filling the package cache"))).toHaveLength(
    replace ? 2 : 1,
  );
  expect(state().failed !== undefined).toBe(replace);
  if (replace) expect(opts.logs.join("\n")).toContain("using the previous package cache");
});

it.each(["setup", "check"])(
  "stops before fixing on the first Ctrl-C during fill %s",
  async (phase) => {
    configure({ [phase]: [STOP_FILL] });
    pushBranch();
    const result = await fix({ ...options(), ticket, note: NOTE, agent: noAgent });
    expect(cacheSandbox.stopped).toBe(true);
    expect(result.reason).toMatch(/stopped/i);
    expect(git(dir, "branch", "--list", BRANCH, "isengard/package-cache-*")).toBe("");
    expect(hasRecords()).toBe(false);
    expect(state()).toEqual({});
    expect(claimHolder(dir)).toBeUndefined();
  },
);

it.each([
  {
    config: {},
    overrides: { providerRefusal: () => "Provider unavailable" },
    why: /Provider unavailable/,
  },
  { config: { minQuotaPercent: 10 }, overrides: LOW_QUOTA, why: /minimum 10%/ },
  { config: { glossary: "missing.md" }, overrides: {}, why: /missing\.md/ },
  {
    config: { sandbox: "docker" },
    overrides: {
      dockerRunner: () => Promise.resolve({ ok: false, timedOut: false, stdout: "" }),
    },
    why: /Docker/,
  },
])("refuses a fix before the fill on $why", async ({ config, overrides, why }) => {
  configure(config);
  pushBranch();
  const opts = options();
  await expect(fix({ ...opts, ...overrides, ticket, note: NOTE, agent: noAgent })).rejects.toThrow(
    why,
  );
  expect(opts.logs.join("\n")).not.toContain("Filling the package cache");
  expect(existsSync(join(dir, PACKAGE_CACHE_PATH))).toBe(false);
  expect(hasRecords()).toBe(false);
});

it("refuses a fix with an unavailable sandbox before starting a fill", async () => {
  configure();
  pushBranch();
  cacheSandbox.ready = false;
  const opts = options();
  await expect(fix({ ...opts, ticket, note: NOTE, agent: noAgent })).rejects.toThrow(
    "Sandbox unavailable",
  );
  expect(opts.logs.join("\n")).not.toContain("Filling the package cache");
  expect(existsSync(join(dir, PACKAGE_CACHE_PATH))).toBe(false);
  expect(hasRecords()).toBe(false);
});

const ask = `printf '\\n## Questions\\n\\n### Question 1\\n\\n**What**: Which name?\\n' >> ${TICKET};
  perl -pi -e 's/done/needs-info/ if /Status/' ${TICKET}; git commit -qam ask`;

async function askFirst() {
  const result = await fix({
    ...options(),
    ticket,
    note: NOTE,
    agent: fakeFixer({ work: ask, text: "" }),
  });
  expect(result.outcome).toBe("asked");
}

it.each(["run", "watch"])(
  "stops a resumed fix's fill on the first Ctrl-C under %s",
  async (entry) => {
    configure({ packageCache: false, setup: [STOP_FILL] });
    pushBranch();
    await askFirst();
    const opts = options();
    await answer({ ...opts, ticket, text: "Use the new name.", noResume: true, agent: noAgent });
    writeFileSync(join(dir, ".isengard/config.local.json"), JSON.stringify({ packageCache: true }));
    const before = records();
    const branch = git(dir, "rev-parse", BRANCH);
    const resume = {
      ...opts,
      agent: noAgent,
      log(line: string) {
        opts.log(line);
        if (entry === "watch" && line.startsWith("Filling the package cache")) {
          expect(readStatus(dir)?.watch?.startedToday).toBe(0);
        }
      },
    };
    if (entry === "run") await run({ ...resume, dryRun: false });
    else await watch({ ...resume, maxChecks: 1 });
    expect(cacheSandbox.stopped).toBe(true);
    expect(opts.logs.join("\n")).toContain("Stopped before the fix started.");
    expect(records()).toEqual(before);
    expect(git(dir, "rev-parse", BRANCH)).toBe(branch);
    expect(git(dir, "branch", "--list", "isengard/package-cache-*")).toBe("");
    expect(state()).toEqual({});
  },
);

it.each(["answer", "run"])(
  "resumes through %s after skipping the previously failed fingerprint",
  async (entry) => {
    configure({ setup: [BROKEN_FILL] });
    pushBranch();
    await askFirst();
    const failed = state().failed;
    expect(failed?.reason).toContain("Setup");
    const opts = { ...options(), agent: fakeFixer({}) };
    const noResume = entry === "run";
    await answer({ ...opts, ticket, text: "Use the new name.", noResume });
    if (noResume) await run({ ...opts, dryRun: false });
    expect(lastTicket(), opts.logs.join("\n")).toMatchObject({
      outcome: "fixed",
      startedBy: entry,
      fix: { resumed: true },
    });
    expect(state()).toEqual({ failed });
    expect(
      opts.logs.filter((line) => line.includes("Skipping a repeat package cache fill")),
    ).toHaveLength(1);
    expect(opts.logs.join("\n")).not.toContain("Filling the package cache");
  },
);

it("records an answer without filling, then fills from the project's base while a feature watch resumes the fix", async () => {
  configure({ featureBranch: "feature/{feature}" });
  pushBranch();
  const baseCommit = git(dir, "rev-parse", "origin/main");
  git(dir, "switch", "-c", "feature/f");
  writeFileSync(join(dir, "package-lock.json"), "{}\n");
  git(dir, "add", "package-lock.json");
  git(dir, "commit", "-qm", "feature packages");
  git(dir, "push", "-u", "origin", "feature/f");
  const local = join(dir, ".isengard/config.local.json");
  writeFileSync(local, JSON.stringify({ packageCache: false, setup: [] }));
  await askFirst();
  rmSync(local);
  const opts = options();
  await answer({ ...opts, ticket, text: "Use the new name.", noResume: true, agent: noAgent });
  expect(existsSync(join(dir, PACKAGE_CACHE_PATH))).toBe(false);
  await watch({ ...opts, maxChecks: 1 });
  expect(lastTicket(), opts.logs.join("\n")).toMatchObject({
    outcome: "fixed",
    startedBy: "watch",
  });
  expect(state().active).toMatchObject({ baseCommit, archives: ["npm.tar"] });
  expect(existsSync(join(dir, BASE_WORKTREE, PACKAGE_CACHE_PATH))).toBe(false);
});
