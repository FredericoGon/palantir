#!/usr/bin/env -S node --experimental-strip-types
import { run } from "./session.ts";

const args = process.argv.slice(2);

if (args[0] !== "run") {
  console.error("Usage: isengard run [--dry-run] [--max-tickets N]");
  process.exit(2);
}

const maxIndex = args.indexOf("--max-tickets");
const maxTickets = maxIndex === -1 ? undefined : Number(args[maxIndex + 1]);
if (maxTickets !== undefined && (!Number.isInteger(maxTickets) || maxTickets < 1)) {
  console.error("--max-tickets needs a positive whole number");
  process.exit(2);
}

try {
  await run({ cwd: process.cwd(), dryRun: args.includes("--dry-run"), maxTickets });
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
