import { defineConfig } from "vitest/config";
import { timeLimit } from "./test/time-limit.ts";

// Many tests run real git (bare remotes, worktrees, sandboxes) in parallel, and on a busy machine some took longer
// than vitest's 5-second default; they timed out without failing. A failing assertion still fails at once.
export default defineConfig({
  test: {
    globalSetup: ["./test/setup-temp.ts", "./test/setup-find.ts"],
    setupFiles: ["./test/setup-home.ts"],
    testTimeout: timeLimit(30_000),
    hookTimeout: timeLimit(10_000),
  },
});
