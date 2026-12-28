/** Paths relative to the project root, with slash separators for records and Git. */
export function featureDir(ticketsDir: string, feature: string): string {
  return `${ticketsDir}/${feature}`;
}

export function specPath(ticketsDir: string, feature: string): string {
  return `${featureDir(ticketsDir, feature)}/spec.md`;
}

export function issuesDir(ticketsDir: string, feature: string): string {
  return `${featureDir(ticketsDir, feature)}/issues`;
}

export function ticketPath(ticketsDir: string, feature: string, file: string): string {
  return `${issuesDir(ticketsDir, feature)}/${file}`;
}

export type TicketsDirResult = { dir: string } | { problem: string };

const RESERVED_TOP_FOLDERS = [".git", ".isengard"];

function hasControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function spellingProblem(value: unknown): string | undefined {
  if (typeof value !== "string" || value === "") return "it must be a non-empty string";
  if (hasControlCharacter(value)) return "it must not hold a control character";
  if (value.includes("\\")) return "it must not hold a backslash";
  if (value.startsWith("/")) return "it must be relative to the project, not absolute";
  return undefined;
}

function shortForm(value: string): string {
  let dir = value;
  while (dir.startsWith("./")) dir = dir.slice(2);
  return dir.replace(/\/+$/, "");
}

function placeProblem(dir: string): string | undefined {
  if (dir === "" || dir === ".") return "it must not be the project folder itself";
  const parts = dir.split("/");
  if (parts.includes("..")) return 'it must not have a ".." part';
  if (parts.some((part) => part === "" || part === "."))
    return 'it must not have an empty or "." part';
  const top = parts[0] ?? "";
  if (RESERVED_TOP_FOLDERS.includes(top)) return `it must not be ${top} or lie inside it`;
  return undefined;
}

/**
 * The rules for the `ticketsDir` setting: its short form, or why it can't be used. Palantír has its own copy of them,
 * `checkTicketsDir` in `server.mjs`, because it doesn't import Isengard's code. Change both together.
 */
export function normalizeTicketsDir(value: unknown): TicketsDirResult {
  const badSpelling = spellingProblem(value);
  if (badSpelling !== undefined) return { problem: badSpelling };
  const dir = shortForm(value as string);
  const badPlace = placeProblem(dir);
  return badPlace === undefined ? { dir } : { problem: badPlace };
}
