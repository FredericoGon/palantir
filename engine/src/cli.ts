#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { answer } from "./answer.ts";
import { run } from "./session.ts";

const args = process.argv.slice(2);

function fail(message: string, code: number): never {
  console.error(message);
  process.exit(code);
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function answerCommand(rest: string[]): Promise<void> {
  const usage = "Usage: isengard answer <ticket> [<text> | --file <path>] [--no-resume]  (text on standard input when neither is given)";
  let filePath: string | undefined;
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--no-resume") continue;
    if (rest[i] === "--file") {
      filePath = rest[++i];
      if (!filePath) fail(usage, 2);
    } else positional.push(rest[i]);
  }
  const [ticket, text] = positional;
  if (!ticket || positional.length > 2 || (filePath && text !== undefined)) fail(usage, 2);
  let body: string;
  if (filePath) body = readFileSync(filePath, "utf8");
  else if (text !== undefined) body = text;
  else if (process.stdin.isTTY) fail(usage, 2);
  else body = await readStdin();
  await answer({ cwd: process.cwd(), ticket, text: body, noResume: rest.includes("--no-resume") });
}

if (args[0] === "answer") {
  try {
    await answerCommand(args.slice(1));
  } catch (error) {
    fail((error as Error).message, 1);
  }
} else if (args[0] === "run") {
  const maxIndex = args.indexOf("--max-tickets");
  const maxTickets = maxIndex === -1 ? undefined : Number(args[maxIndex + 1]);
  if (maxTickets !== undefined && (!Number.isInteger(maxTickets) || maxTickets < 1)) {
    fail("--max-tickets needs a positive whole number", 2);
  }
  try {
    await run({ cwd: process.cwd(), dryRun: args.includes("--dry-run"), maxTickets });
  } catch (error) {
    fail((error as Error).message, 1);
  }
} else {
  fail("Usage: isengard run [--dry-run] [--max-tickets N]\n       isengard answer <ticket> <text> [--file <path>] [--no-resume]", 2);
}
