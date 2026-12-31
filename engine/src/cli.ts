#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { answer } from "./answer.ts";
import { listChat, openChat } from "./adapters/chat.ts";
import { loadFeatureConfig } from "./adapters/feature-config.ts";
import { finish } from "./adapters/finish.ts";
import { fix, readNote } from "./adapters/fix.ts";
import { formatFixList, listFix } from "./adapters/fix-list.ts";
import { formatChatList } from "./core/chat.ts";
import { ChoiceError } from "./choice.ts";
import { login } from "./login.ts";
import { merge } from "./merge.ts";
import { plan } from "./plan.ts";
import { formatQuotas, projectQuotas } from "./quota.ts";
import { formatTickets, tickets } from "./overview.ts";
import { retry } from "./retry.ts";
import { RunCommandError, runCommand, standardTerminal } from "./run-command.ts";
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

function requireOptionValue(rest: string[], index: number, usage: string): string {
  const value = rest.at(index);
  if (!value) fail(usage, 2);
  return value;
}

function parseAnswerArgs(
  rest: string[],
  usage: string,
): { ticket: string; text?: string; filePath?: string; noResume: boolean; ignoreQuota: boolean } {
  let filePath: string | undefined;
  let noResume = false;
  let ignoreQuota = false;
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const arg = rest.at(i);
    if (arg === "--no-resume") noResume = true;
    else if (arg === "--ignore-quota") ignoreQuota = true;
    else if (arg === "--file") filePath = requireOptionValue(rest, ++i, usage);
    else if (arg !== undefined) positional.push(arg);
  }
  const ticket = positional.at(0);
  const text = positional.at(1);
  if (!ticket || positional.length > 2 || (filePath && text !== undefined)) fail(usage, 2);
  return {
    ticket,
    ...(text !== undefined ? { text } : {}),
    ...(filePath !== undefined ? { filePath } : {}),
    noResume,
    ignoreQuota,
  };
}

async function answerCommand(rest: string[]): Promise<void> {
  const usage =
    "Usage: isengard answer <ticket | feature> [<text> | --file <path>] [--no-resume] [--ignore-quota]  (text on standard input when neither is given)";
  const parsed = parseAnswerArgs(rest, usage);
  let body: string;
  if (parsed.filePath) body = readFileSync(parsed.filePath, "utf8");
  else if (parsed.text !== undefined) body = parsed.text;
  else if (process.stdin.isTTY) fail(usage, 2);
  else body = await readStdin();
  await answer({
    cwd: process.cwd(),
    ticket: parsed.ticket,
    text: body,
    noResume: parsed.noResume,
    ...(parsed.ignoreQuota ? { ignoreQuota: true } : {}),
  });
}

const MERGE_VALUE_FLAGS = new Set(["--head", "--provider"]);
const MERGE_SWITCHES = new Set(["--checked", "--accept-failure", "--ignore-quota"]);
const MERGE_USAGE = "isengard merge <feature>/<NN | plan> [--checked] [--accept-failure] [--head <sha>] [--provider <name>] [--ignore-quota]";

function parseMergeArgs(
  rest: string[],
  usage: string,
): { ticket: string; head?: string; provider?: string; checked: boolean; acceptFailure: boolean; ignoreQuota: boolean } {
  const values = new Map<string, string>();
  const switches = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const arg = rest.at(i) ?? "";
    if (MERGE_VALUE_FLAGS.has(arg)) values.set(arg, requireOptionValue(rest, ++i, usage));
    else if (MERGE_SWITCHES.has(arg)) switches.add(arg);
    else positional.push(arg);
  }
  const ticket = positional.at(0);
  if (positional.length !== 1 || !ticket || ticket.startsWith("--") || !/^.+\/(\d+|plan)$/.test(ticket)) {
    fail(usage, 2);
  }
  const head = values.get("--head");
  const provider = values.get("--provider");
  return {
    ticket,
    checked: switches.has("--checked"),
    acceptFailure: switches.has("--accept-failure"),
    ignoreQuota: switches.has("--ignore-quota"),
    ...(head !== undefined ? { head } : {}),
    ...(provider !== undefined ? { provider } : {}),
  };
}

async function mergeCommand(rest: string[]): Promise<void> {
  const usage = `Usage: ${MERGE_USAGE}`;
  const parsed = parseMergeArgs(rest, usage);
  const result = await merge({
    cwd: process.cwd(),
    ticket: parsed.ticket,
    checked: parsed.checked,
    acceptFailure: parsed.acceptFailure,
    ...(parsed.head !== undefined ? { head: parsed.head } : {}),
    ...(parsed.provider !== undefined ? { provider: parsed.provider } : {}),
    ...(parsed.ignoreQuota ? { ignoreQuota: true } : {}),
  });
  if (result.outcome !== "merged") process.exitCode = 1;
}

/** `--json` belongs to `--list`, which takes neither a note nor `--ignore-quota`. */
function listFlagsFit(flags: {
  list: boolean;
  json: boolean;
  given: (string | undefined)[];
  ignoreQuota: boolean;
}): boolean {
  if (!flags.list) return !flags.json;
  return flags.given.every((g) => g === undefined) && !flags.ignoreQuota;
}

function parseFixArgs(
  rest: string[],
  usage: string,
): {
  ticket: string;
  note?: string;
  noteFile?: string;
  ignoreQuota: boolean;
  list: boolean;
  json: boolean;
} {
  const values = new Map<string, string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const arg = rest.at(i) ?? "";
    if (arg !== "--note" && arg !== "--note-file") positional.push(arg);
    else values.set(arg, rest.at(++i) ?? fail(usage, 2));
  }
  const ticket = positional.find((a) => !a.startsWith("--"));
  const flags = ["--ignore-quota", "--list", "--json"];
  const unknown = positional.filter((a) => a !== ticket && !flags.includes(a));
  if (!ticket || unknown.length > 0 || !/^.+\/\d+$/.test(ticket)) fail(usage, 2);
  const note = values.get("--note");
  const noteFile = values.get("--note-file");
  const list = positional.includes("--list");
  const json = positional.includes("--json");
  const ignoreQuota = positional.includes("--ignore-quota");
  if (!listFlagsFit({ list, json, given: [note, noteFile], ignoreQuota })) fail(usage, 2);
  return {
    ticket,
    ignoreQuota,
    list,
    json,
    ...(note !== undefined ? { note } : {}),
    ...(noteFile !== undefined ? { noteFile } : {}),
  };
}

async function fixCommand(rest: string[]): Promise<void> {
  const usage =
    'Usage: isengard fix <feature>/<NN> [--note "<text>" | --note-file <path>] [--ignore-quota]\n       isengard fix <feature>/<NN> --list [--json]';
  const parsed = parseFixArgs(rest, usage);
  if (parsed.list) {
    const list = await listFix({ cwd: process.cwd(), ticket: parsed.ticket });
    console.log(parsed.json ? JSON.stringify(list, null, 2) : formatFixList(list));
    return;
  }
  // Read first, before anything else happens: the file is never deleted.
  const note = readNote(parsed);
  const result = await fix({
    cwd: process.cwd(),
    ticket: parsed.ticket,
    ...(note !== null ? { note } : {}),
    ...(parsed.ignoreQuota ? { ignoreQuota: true } : {}),
  });
  if (result.outcome !== "fixed" && result.outcome !== "asked") process.exitCode = 1;
}

/** `--json` belongs to `--list`, which takes none of `--role`, `--conversation`, `--model`; `--role` and `--conversation` are mutually exclusive. */
function chatFlagsFit(flags: {
  list: boolean;
  json: boolean;
  role: string | undefined;
  conversation: string | undefined;
  model: string | undefined;
}): boolean {
  if (flags.list) {
    return (
      flags.role === undefined && flags.conversation === undefined && flags.model === undefined
    );
  }
  return !flags.json && !(flags.role !== undefined && flags.conversation !== undefined);
}

const isChatTicketId = (value: string): boolean =>
  /^[^/\\]+\/(\d+|plan)$/.test(value) && !value.startsWith("./") && !value.startsWith("../");

function parseChatArgs(
  rest: string[],
  usage: string,
): {
  ticket: string;
  list: boolean;
  json: boolean;
  role?: string;
  conversation?: string;
  model?: string;
} {
  const valueFlags = new Set(["--role", "--conversation", "--model"]);
  const values = new Map<string, string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const arg = rest.at(i) ?? "";
    if (!valueFlags.has(arg)) positional.push(arg);
    else values.set(arg, requireOptionValue(rest, ++i, usage));
  }
  const tickets = positional.filter((a) => !a.startsWith("--"));
  const ticket = tickets.length === 1 ? tickets.at(0) : undefined;
  const flags = ["--list", "--json"];
  const unknown = positional.filter((a) => a.startsWith("--") && !flags.includes(a));
  if (!ticket || !isChatTicketId(ticket) || unknown.length > 0) fail(usage, 2);
  const list = positional.includes("--list");
  const json = positional.includes("--json");
  const role = values.get("--role");
  const conversation = values.get("--conversation");
  const model = values.get("--model");
  if (!chatFlagsFit({ list, json, role, conversation, model })) fail(usage, 2);
  return {
    ticket,
    list,
    json,
    ...(role !== undefined ? { role } : {}),
    ...(conversation !== undefined ? { conversation } : {}),
    ...(model !== undefined ? { model } : {}),
  };
}

async function chatCommand(rest: string[]): Promise<void> {
  const usage =
    "Usage: isengard chat <feature>/<NN | plan> [--role <role> | --conversation <id>] [--model <model>]\n       isengard chat <feature>/<NN | plan> --list [--json]";
  const parsed = parseChatArgs(rest, usage);
  if (parsed.list) {
    const list = await listChat({ cwd: process.cwd(), ticket: parsed.ticket });
    console.log(parsed.json ? JSON.stringify(list, null, 2) : formatChatList(list));
    return;
  }
  process.exitCode = await openChat({
    cwd: process.cwd(),
    ticket: parsed.ticket,
    terminal: standardTerminal(),
    ...(parsed.role !== undefined ? { role: parsed.role } : {}),
    ...(parsed.conversation !== undefined ? { conversation: parsed.conversation } : {}),
    ...(parsed.model !== undefined ? { model: parsed.model } : {}),
  });
}

function parsePlanArgs(
  rest: string[],
  usage: string,
): { feature: string; provider?: string; ignoreQuota: boolean } {
  let ignoreQuota = false;
  let provider: string | undefined;
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const arg = rest.at(i);
    if (arg === "--ignore-quota") ignoreQuota = true;
    else if (arg === "--provider") {
      provider = rest.at(++i);
      if (!provider || provider.startsWith("--")) fail(usage, 2);
    } else if (arg !== undefined) positional.push(arg);
  }
  const feature = positional.at(0);
  if (positional.length !== 1 || !feature || feature.startsWith("--")) fail(usage, 2);
  return {
    feature,
    ignoreQuota,
    ...(provider !== undefined ? { provider } : {}),
  };
}

async function planCommand(rest: string[]): Promise<void> {
  const usage = "Usage: isengard plan <feature> [--provider <name>|alternate] [--ignore-quota]";
  const parsed = parsePlanArgs(rest, usage);
  const terminal = standardTerminal();
  await plan({
    cwd: process.cwd(),
    feature: parsed.feature,
    ...(terminal !== undefined ? { terminal } : {}),
    ...(parsed.provider !== undefined ? { provider: parsed.provider } : {}),
    ...(parsed.ignoreQuota ? { ignoreQuota: true } : {}),
  });
}

if (args[0] === "answer") {
  try {
    await answerCommand(args.slice(1));
  } catch (error) {
    fail((error as Error).message, 1);
  }
} else if (args[0] === "run") {
  try {
    await runCommand(args.slice(1), process.cwd(), standardTerminal());
  } catch (error) {
    fail((error as Error).message, error instanceof RunCommandError ? error.code : 1);
  }
} else if (args[0] === "merge") {
  try {
    await mergeCommand(args.slice(1));
  } catch (error) {
    fail((error as Error).message, error instanceof ChoiceError ? 2 : 1);
  }
} else if (args[0] === "fix") {
  try {
    await fixCommand(args.slice(1));
  } catch (error) {
    fail((error as Error).message, 1);
  }
} else if (args[0] === "chat") {
  try {
    await chatCommand(args.slice(1));
  } catch (error) {
    fail((error as Error).message, 1);
  }
} else if (args[0] === "finish") {
  const skipAnalysis = args[1] === "--skip-analysis";
  if (args.length !== (skipAnalysis ? 2 : 1)) fail("Usage: isengard finish [--skip-analysis]", 2);
  try {
    await finish({ cwd: process.cwd(), skipAnalysis });
  } catch (error) {
    fail((error as Error).message, 1);
  }
} else if (args[0] === "plan") {
  try {
    await planCommand(args.slice(1));
  } catch (error) {
    fail((error as Error).message, error instanceof ChoiceError ? 2 : 1);
  }
} else if (args[0] === "tickets") {
  const rest = args.slice(1);
  if (rest.some((a) => a !== "--json")) fail("Usage: isengard tickets [--json]", 2);
  try {
    const cwd = process.cwd();
    const featureConfig = loadFeatureConfig(cwd, { fromWatch: true });
    const json = rest.includes("--json");
    const overview = tickets({ cwd, includeEstimates: json }, featureConfig);
    console.log(json ? JSON.stringify(overview, null, 2) : formatTickets(overview, featureConfig.config.ticketsDir));
  } catch (error) {
    fail((error as Error).message, 1);
  }
} else if (args[0] === "quota") {
  const rest = args.slice(1);
  if (rest.some((a) => a !== "--json")) fail("Usage: isengard quota [--json]", 2);
  try {
    const report = await projectQuotas(process.cwd());
    console.log(rest.includes("--json") ? JSON.stringify(report, null, 2) : formatQuotas(report));
  } catch (error) {
    fail((error as Error).message, 1);
  }
} else if (args[0] === "retry") {
  const ticket = args.at(1);
  if (args.length !== 2 || ticket === undefined) fail("Usage: isengard retry <ticket>", 2);
  try {
    retry({ cwd: process.cwd(), ticket });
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
  try {
    process.exitCode = await login(args.slice(1));
  } catch (error) {
    fail((error as Error).message, 1);
  }
} else if (args[0] === "watch") {
  const usage = "Usage: isengard watch [--interval <minutes>] [--max-tickets-per-day <n>]";
  const flags = new Map<string, number>();
  const rest = args.slice(1);
  for (let i = 0; i < rest.length; i += 2) {
    const name = rest[i];
    const value = Number(rest[i + 1]);
    if (name !== "--interval" && name !== "--max-tickets-per-day") fail(usage, 2);
    if (!Number.isInteger(value) || value < 1) fail(`${name} needs a positive whole number`, 2);
    flags.set(name, value);
  }
  const intervalMinutes = flags.get("--interval");
  const maxTicketsPerDay = flags.get("--max-tickets-per-day");
  try {
    await watch({
      cwd: process.cwd(),
      ...(intervalMinutes === undefined ? {} : { intervalMinutes }),
      ...(maxTicketsPerDay === undefined ? {} : { maxTicketsPerDay }),
    });
  } catch (error) {
    fail((error as Error).message, 1);
  }
} else {
  fail(`Usage: isengard run [<feature>/<NN>] [--dry-run] [--max-tickets N] [--provider <name>|alternate] [--ignore-quota]\n       isengard watch [--interval <minutes>] [--max-tickets-per-day <n>]\n       isengard plan <feature> [--provider <name>|alternate] [--ignore-quota]\n       ${MERGE_USAGE}\n       isengard fix <feature>/<NN> [--note "<text>" | --note-file <path>] [--ignore-quota]\n       isengard fix <feature>/<NN> --list [--json]\n       isengard chat <feature>/<NN | plan> [--role <role> | --conversation <id>] [--model <model>]\n       isengard chat <feature>/<NN | plan> --list [--json]\n       isengard finish [--skip-analysis]\n       isengard tickets [--json]\n       isengard quota [--json]\n       isengard retry <ticket>\n       isengard stop [--now]\n       isengard login antigravity [--remove]\n       isengard login codex [--remove]\n       isengard answer <ticket | feature> <text> [--file <path>] [--no-resume] [--ignore-quota]`, 2);
}
