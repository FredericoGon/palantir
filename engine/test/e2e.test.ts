import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { PullRequestOpener } from "../src/publisher.ts";
import { run } from "../src/session.ts";

const enabled = process.env.ISENGARD_E2E === "1";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

describe.skipIf(!enabled)("end to end: a real Claude Code agent in a real bwrap sandbox", () => {
  it("takes a ticket on a throwaway repo through the implementer and the reviewer", { timeout: 1_800_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "isengard-e2e-"));
    try {
      git(dir, "init", "-b", "main");
      git(dir, "config", "user.email", "t@example.com");
      git(dir, "config", "user.name", "Test");
      mkdirSync(join(dir, ".scratch/demo/issues"), { recursive: true });
      writeFileSync(join(dir, ".scratch/demo/spec.md"), "# Demo\n\nA tiny repo with a greeting file.\n");
      writeFileSync(
        join(dir, ".scratch/demo/issues/01-greeting.md"),
        "# Add a greeting\n\n**What to build:** Create `hello.txt` containing the line `hello`.\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n\n- [ ] `hello.txt` exists\n",
      );
      git(dir, "add", "-A");
      git(dir, "commit", "-m", "tickets");
      // Sandcastle only passes keys declared in the repo's .sandcastle/.env into the
      // sandbox; an empty value falls back to the same variable in the environment.
      mkdirSync(join(dir, ".sandcastle"), { recursive: true });
      writeFileSync(join(dir, ".sandcastle/.env"), "CLAUDE_CODE_OAUTH_TOKEN=\n");

      const opened: string[] = [];
      const publisher: PullRequestOpener = {
        async openPullRequest(request) {
          opened.push(request.branch);
          return "https://example.test/pull/1";
        },
      };
      const result = await run({ cwd: dir, dryRun: false, log: () => {}, warn: () => {}, publisher });

      expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
      expect(opened).toEqual(["sandcastle/demo/01-greeting"]);
      const roles = readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l))
        .filter((r) => r.kind === "run")
        .map((r) => r.role);
      expect(roles[0]).toBe("implementer");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
