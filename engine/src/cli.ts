#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { answer } from "./answer.ts";
import { login } from "./login.ts";
import { merge } from "./merge.ts";
import { plan } from "./plan.ts";
import { formatQuotas, projectQuotas } from "./quota.ts";
import { formatTickets, tickets } from "./overview.ts";
import { retry } from "./retry.ts";
import { run } from "./session.ts";
import { stop } from "./stop.ts";
import { watch } from "./watch.ts";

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
  const usage = "Usage: isengard answer <ticket | feature> [<text> | --file <path>] [--no-resume]  (text on standard input when neither is given)";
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
  const ticket = args.slice(1).find((a, i, rest) => !a.startsWith("--") && rest[i - 1] !== "--max-tickets");
  const usage = "Usage: isengard run [<feature>/<NN>] [--dry-run] [--max-tickets N]  (--max-tickets does not go with a ticket)";
  if (ticket !== undefined && (maxTickets !== undefined || !/^.+\/\d+$/.test(ticket))) fail(usage, 2);
  try {
    await run({ cwd: process.cwd(), dryRun: args.includes("--dry-run"), maxTickets, ticket });
  } catch (error) {
    fail((error as Error).message, 1);
  }
} else if (args[0] === "merge") {
  const usage = "Usage: isengard merge <feature>/<NN | plan> [--checked] [--head <sha>]";
  const rest = args.slice(1);
  let head: string | undefined;
  let checked = false;
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--head") {
      head = rest[++i];
      if (!head) fail(usage, 2);
    } else if (rest[i] === "--checked") checked = true;
    else positional.push(rest[i]);
  }
  if (positional.length !== 1 || positional[0].startsWith("--") || !/^.+\/(\d+|plan)$/.test(positional[0])) fail(usage, 2);
  try {
    const result = await merge({ cwd: process.cwd(), ticket: positional[0], head, checked });
    if (result.outcome !== "merged") process.exitCode = 1;
  } catch (error) {
    fail((error as Error).message, 1);
  }
} else if (args[0] === "plan") {
  if (args.length !== 2 || args[1].startsWith("--")) fail("Usage: isengard plan <feature>", 2);
  try {
    await plan({ cwd: process.cwd(), feature: args[1] });
  } catch (error) {
    fail((error as Error).message, 1);
  }
} else if (args[0] === "tickets") {
  const rest = args.slice(1);
  if (rest.some((a) => a !== "--json")) fail("Usage: isengard tickets [--json]", 2);
  try {
    const overview = tickets({ cwd: process.cwd() });
    console.log(rest.includes("--json") ? JSON.stringify(overview, null, 2) : formatTickets(overview));
  } catch (error) {
    fail((error as Error).message, 1);
  }
} else if (args[0] === "quota") {
  const rest = args.slice(1);
  if (rest.some((a) => a !== "--json")) fail("Usage: isengard quota [--json]", 2);
  try {
    const report = projectQuotas(process.cwd());
    console.log(rest.includes("--json") ? JSON.stringify(report, null, 2) : formatQuotas(report));
  } catch (error) {
    fail((error as Error).message, 1);
  }
} else if (args[0] === "retry") {
  if (args.length !== 2) fail("Usage: isengard retry <ticket>", 2);
  try {
    retry({ cwd: process.cwd(), ticket: args[1] });
  } catch (error) {
    fail((error as Error).message, 1);
  }
} else if (args[0] === "stop") {
  const rest = args.slice(1);
  if (rest.some((a) => a !== "--now")) fail("Usage: isengard stop [--now]", 2);
  try {
    await stop({ cwd: process.cwd(), now: rest.includes("--now") });
  } catch (error) {
    fail((error as Error).message, 1);
  }
} else if (args[0] === "login") {
  process.exitCode = login(args.slice(1));
} else if (args[0] === "watch") {
  const usage = "Usage: isengard watch [--interval <minutes>] [--max-tickets-per-day <n>]";
  const flags: Record<string, number> = {};
  const rest = args.slice(1);
  for (let i = 0; i < rest.length; i += 2) {
    const name = rest[i];
    const value = Number(rest[i + 1]);
    if (name !== "--interval" && name !== "--max-tickets-per-day") fail(usage, 2);
    if (!Number.isInteger(value) || value < 1) fail(`${name} needs a positive whole number`, 2);
    flags[name] = value;
  }
  try {
    await watch({ cwd: process.cwd(), intervalMinutes: flags["--interval"], maxTicketsPerDay: flags["--max-tickets-per-day"] });
  } catch (error) {
    fail((error as Error).message, 1);
  }
} else {
  fail("Usage: isengard run [<feature>/<NN>] [--dry-run] [--max-tickets N]\n       isengard watch [--interval <minutes>] [--max-tickets-per-day <n>]\n       isengard plan <feature>\n       isengard merge <feature>/<NN | plan> [--checked] [--head <sha>]\n       isengard tickets [--json]\n       isengard quota [--json]\n       isengard retry <ticket>\n       isengard stop [--now]\n       isengard login antigravity [--remove]\n       isengard answer <ticket | feature> <text> [--file <path>] [--no-resume]", 2);
}
