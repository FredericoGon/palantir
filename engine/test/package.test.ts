import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const engineDir = join(import.meta.dirname, "..");
let work: string;
let packDir: string;
let tarball: string;
let project: string;

const sh = (cwd: string, cmd: string, ...args: string[]) =>
  execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/**
 * Copies the engine without its build. Packing rebuilds `dist` from nothing, and the sandbox tests running at the same
 * time mount the engine's own `dist` (it is on npm's PATH), so building in place breaks them now and then.
 */
function copyEngine(to: string): void {
  const skipped = new Set(["dist", "node_modules"].map((name) => join(engineDir, name)));
  cpSync(engineDir, to, { recursive: true, filter: (source) => !skipped.has(source) });
  symlinkSync(join(engineDir, "node_modules"), join(to, "node_modules"), "dir");
}

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "isengard-pkg-"));
  packDir = join(work, "engine");
  copyEngine(packDir);
  const name = sh(packDir, "npm", "pack", "--silent", "--pack-destination", work).split("\n").pop()!;
  tarball = join(work, name);

  project = join(work, "project");
  mkdirSync(join(project, ".scratch/f/issues"), { recursive: true });
  writeFileSync(
    join(project, ".scratch/f/issues/01-a.md"),
    "# A thing\n\n**Blocked by:** None (can start immediately)\n\n**Status:** ready-for-agent\n",
  );
  writeFileSync(join(project, "main.py"), "print('not a JavaScript project')\n");
  sh(project, "git", "init", "-q", "-b", "main");
  sh(project, "git", "add", "-A");
  sh(project, "git", "-c", "user.name=t", "-c", "user.email=t@example.test", "commit", "-qm", "init");
  // Install into a separate folder so the project itself needs no package.json.
  const tools = join(work, "tools");
  mkdirSync(tools);
  writeFileSync(join(tools, "package.json"), "{}");
  sh(tools, "npm", "install", "--silent", "--no-audit", "--no-fund", tarball);
}, 300_000);

afterAll(() => rmSync(work, { recursive: true, force: true }));

describe("installed package", () => {
  it("runs `isengard run --dry-run` in a project with no package.json", () => {
    const bin = join(work, "tools/node_modules/.bin/isengard");
    const out = sh(project, bin, "run", "--dry-run");
    expect(out).toContain("sandcastle/f/01-a");
    expect(readdirSync(project).sort()).toEqual([".git", ".scratch", "main.py"]);
  });

  it("pins Sandcastle exactly", () => {
    const pkg = JSON.parse(readFileSync(join(engineDir, "package.json"), "utf8"));
    expect(pkg.dependencies["@ai-hero/sandcastle"]).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("ships only built files, with no project or account details", () => {
    const listing = sh(packDir, "npm", "pack", "--dry-run", "--json", "--ignore-scripts");
    // npm 11 prints a list of packages, npm 12 an object keyed by package name.
    const packs = Object.values(JSON.parse(listing) as Record<string, { files: { path: string }[] }>);
    const files = (packs.at(0)?.files ?? []).map((f) => f.path);
    expect(files.every((f) => f === "package.json" || f.startsWith("dist/") || f.startsWith("roles/") || /^(readme|license)/i.test(f))).toBe(true);
    for (const f of ["implementer", "merger", "planner", "reviewer", "shared/guidance", "shared/private-details", "shared/question", "shared/retro", "shared/spec-checklist"]) {
      expect(files).toContain(`roles/${f}.md`);
    }
    for (const f of files.filter((f) => f.endsWith(".js") || f === "package.json")) {
      let text = readFileSync(join(packDir, f), "utf8");
      // The package's name, repository and links point at the maintainer's account and repo by design,
      // and so do dev dependencies on the maintainer's own tools (they are never installed for users).
      // The shared glossary, Gradle home and package cache mount use fixed paths inside the sandbox home.
      if (f === "package.json")
        text = JSON.stringify({ ...JSON.parse(text), name: undefined, repository: undefined, homepage: undefined, bugs: undefined, devDependencies: undefined });
      expect(text).not.toMatch(/fredericogon|\/home\/(?!agent\/(?:shared-glossary\.md\b|\.gradle"|\.isengard-package-cache"))|palantir/i);
    }
  });
});
