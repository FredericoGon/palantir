import { defineConfig } from "vitest/config";

// Many tests run real git (bare remotes, worktrees, sandboxes) in parallel, and on a busy machine some took longer
// than vitest's 5-second default; they timed out without failing. A failing assertion still fails at once.
// The whole suite can take eight times as long on macOS as on Linux, so macOS gets longer limits.
const slow = process.platform === "darwin" ? 4 : 1;

export default defineConfig({
  test: {
    globalSetup: ["./test/setup-temp.ts", "./test/setup-find.ts"],
    setupFiles: ["./test/setup-home.ts"],
    testTimeout: 30_000 * slow,
    hookTimeout: 10_000 * slow,
  },
});
