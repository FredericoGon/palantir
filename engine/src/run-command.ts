import { createInterface } from "node:readline/promises";
import { ChoiceError, type Terminal } from "./choice.ts";
import { run, type RunOptions } from "./session.ts";

export const RUN_USAGE =
  "Usage: isengard run [<feature>/<NN>] [--dry-run] [--max-tickets N] [--provider <name>|alternate] [--ignore-quota]  (--max-tickets does not go with a ticket)";

/** A usage error or a refusal: the command line exits with `code`. */
export class RunCommandError extends Error {
  code: number;
  constructor(message: string, code: number) {
    super(message);
    this.code = code;
  }
}

/** The terminal on standard input and output, or undefined when either is not one. */
export function standardTerminal(): Terminal | undefined {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return undefined;
  let waiting: ReturnType<typeof createInterface> | undefined;
  return {
    print: (line) => console.log(line),
    ask: async (prompt) => {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      waiting = rl;
      // Readline takes Ctrl-C itself in a terminal; pass it on as the signal it is.
      rl.on("SIGINT", () => process.emit("SIGINT"));
      try {
        return await rl.question(prompt);
      } finally {
        rl.close();
        waiting = undefined;
      }
    },
    close: () => waiting?.close(),
  };
}

/** Runs `isengard run` with its arguments; `terminal` is where the choice of provider is asked, when there is one. */
export async function runCommand(
  args: string[],
  cwd: string,
  terminal: Terminal | undefined,
  overrides: Partial<RunOptions> = {},
): Promise<void> {
  let maxTickets: number | undefined;
  let provider: string | undefined;
  let dryRun = false;
  let ignoreQuota = false;
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--dry-run") dryRun = true;
    else if (a === "--ignore-quota") ignoreQuota = true;
    else if (a === "--max-tickets") {
      maxTickets = Number(args[++i]);
      if (!Number.isInteger(maxTickets) || maxTickets < 1) throw new RunCommandError("--max-tickets needs a positive whole number", 2);
    } else if (a === "--provider") {
      provider = args[++i];
      if (!provider || provider.startsWith("--")) throw new RunCommandError(RUN_USAGE, 2);
    } else positional.push(a);
  }
  const ticket = positional.at(0);
  if (positional.length > 1 || (ticket !== undefined && (maxTickets !== undefined || !/^.+\/\d+$/.test(ticket)))) {
    throw new RunCommandError(RUN_USAGE, 2);
  }
  try {
    await run({
      cwd,
      dryRun,
      ...(ignoreQuota ? { ignoreQuota: true } : {}),
      ...(maxTickets === undefined ? {} : { maxTickets }),
      ...(ticket === undefined ? {} : { ticket }),
      ...(provider === undefined ? {} : { provider }),
      ...(terminal === undefined ? {} : { terminal }),
      requireChoice: terminal === undefined,
      ...overrides,
    });
  } catch (error) {
    throw new RunCommandError((error as Error).message, error instanceof ChoiceError ? 2 : 1);
  }
}
