import { failingCommands, type CheckAttempt } from "./check.ts";

/** What the base check says about a check that failed on the updated branch. */
export type BaseVerdict =
  { readonly broken: true; readonly commands: readonly string[] } | { readonly broken: false };

/**
 * Whether the base itself is broken: only the commands that failed on the branch count, so a command that fails on the
 * base alone, but passed on the branch, does not.
 */
export function judgeBase(onBranch: CheckAttempt, onBase: CheckAttempt): BaseVerdict {
  const failedOnBase = new Set(failingCommands(onBase).map((result) => result.command));
  const commands = failingCommands(onBranch)
    .map((result) => result.command)
    .filter((command) => failedOnBase.has(command));
  return commands.length > 0 ? { broken: true, commands } : { broken: false };
}

const quoted = (commands: readonly string[]): string =>
  commands.map((command) => `\`${command}\``).join(", ");

/** Why a merge whose check also fails on the base was not merged: the base is broken, and which commands show it. */
export function brokenBaseReason(
  baseBranch: string,
  commands: readonly string[],
  resolvedConflict: boolean,
): string {
  const stopped = resolvedConflict ? "there was no check fix-up" : "the merger did not start";
  return [
    `The base itself is broken: ${quoted(commands)} also failed on ${baseBranch}'s commit alone, so ${stopped}.`,
    "Nothing was pushed; the output is in `.isengard/runs.jsonl`.",
  ].join(" ");
}

/** Why a merge was not merged when the base check could not run: its first line, never output. */
export function baseCheckStartReason(message: string): string {
  const first = message.split("\n", 1).at(0) ?? "";
  return `The check failed on the update, and the check of the base alone could not start, so nothing was pushed: ${first}`;
}

/** Why a merge was not merged when the merger could not start after a failed check, with the reason it gave. */
export function mergerCannotStartReason(failed: CheckAttempt, message: string): string {
  const commands = failingCommands(failed).map((result) => result.command);
  return [
    `The project's check failed on the update (${quoted(commands)}), and the merger could not start: ${message}`,
    "Nothing was pushed; the output is in `.isengard/runs.jsonl`.",
  ].join(" ");
}

/** One failed command with the end of its output, as a prompt shows it. */
export interface FailedCommandForPrompt {
  readonly command: string;
  readonly output?: string | undefined;
  readonly timedOut: boolean;
  readonly exitCode: number | null;
}

/** The section of a prompt that lists failed check commands, each with how it ended and the end of its output. */
export function failedCommandsSection(failures: readonly FailedCommandForPrompt[]): string[] {
  return failures.flatMap((failure) => [
    `### \`${failure.command}\``,
    failure.timedOut ? "It timed out." : `It exited with code ${String(failure.exitCode)}.`,
    "```",
    failure.output ?? "",
    "```",
  ]);
}

/** What the merger's prompt needs when it fixes a check on a committed merge. */
export interface MergeCheckFix {
  readonly branch: string;
  readonly baseBranch: string;
  readonly baseCommit: string;
  readonly mergeCommit: string;
}

/** The prompt section for the merger when the check failed on a committed merge. */
export function mergeCheckFixSection(
  fix: MergeCheckFix,
  failed: CheckAttempt,
  resolvedConflict: boolean,
): string {
  const merge = resolvedConflict
    ? `The merger resolved the conflict with \`${fix.baseCommit}\` (\`origin/${fix.baseBranch}\`) on \`${fix.branch}\`. The branch is now at \`${fix.mergeCommit}\`.`
    : `Isengard already merged the commit \`${fix.baseCommit}\` (the latest \`origin/${fix.baseBranch}\`) into \`${fix.branch}\` with Git, with no conflict, and committed it as \`${fix.mergeCommit}\`.`;
  const heading = resolvedConflict
    ? "## The check after resolving the conflict"
    : "## The check that the merge broke";
  return [
    heading,
    `${merge} Do not merge again. Isengard ran the project's check on the merge, and these commands failed. These commands pass on \`${fix.baseBranch}\` alone. The end of each output follows.`,
    ...failedCommandsSection(failingCommands(failed)),
    "Make the check pass on top of the merge: fix the cause, run the failing commands again, and commit. Do not loosen the project's standards to make a check pass: do not edit the standards' configuration, grow a baseline, add an ignore or relax a rule. Keep the ticket's status as it is. Isengard runs the check again afterwards.",
  ].join("\n\n");
}
