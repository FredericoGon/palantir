import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it("keeps `git config --global` in a test away from the home folder", () => {
  // A throwaway home, so that this test cannot harm the real one if the setup stops working.
  const home = mkdtempSync(join(tmpdir(), "isengard-fake-home-"));
  try {
    execFileSync("git", ["config", "--global", "user.name", "Probe"], {
      env: { ...process.env, HOME: home, XDG_CONFIG_HOME: home },
    });
    expect(existsSync(join(home, ".gitconfig"))).toBe(false);
    expect(readFileSync(process.env.GIT_CONFIG_GLOBAL ?? "", "utf8")).toContain("Probe");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
