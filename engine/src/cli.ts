#!/usr/bin/env -S node --experimental-strip-types
import { run } from "./session.ts";

const args = process.argv.slice(2);

if (args[0] !== "run") {
  console.error("Usage: isengard run [--dry-run]");
  process.exit(2);
}

try {
  await run({ cwd: process.cwd(), dryRun: args.includes("--dry-run") });
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
