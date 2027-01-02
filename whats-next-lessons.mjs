import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const SESSION_FOLDER_WARNING = "Could not read the session lessons folder. Check sessionLessons.folder in palantir.config.json.";
const AGENT_FOLDER_WARNING = "Could not read the Isengard lesson inbox. Check ISENGARD_HOME and the inbox permissions.";
const AGENT_NOTE = "Run this command in a chat in Palantír's own repo.";
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const nonEmptyString = (value) => typeof value === "string" && value.trim().length > 0;
const byText = (a, b) => a < b ? -1 : Number(a > b);

function frontMatterValue(raw) {
  const quoted = raw.match(/^("(?:\\.|[^"\\])*")(?:[ \t]+#.*)?$/);
  const value = quoted?.[1] ?? raw.replace(/(?:^|[ \t]+)#.*$/, "");
  try {
    return JSON.parse(value);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return value;
  }
}

function splitFrontMatter(text) {
  const block = text.match(/^---[ \t]*\n((?:.*\n)*?)---[ \t]*(?:\n|$)/);
  const fields = new Map();
  if (!block) return { fields, body: text };
  for (const line of block[1].split("\n")) {
    const pair = line.match(/^(summary|started|kind):[ \t]*(.*)$/);
    if (!pair) continue;
    const value = frontMatterValue(pair[2].trim());
    if (nonEmptyString(value)) fields.set(pair[1], value.trim());
  }
  return { fields, body: text.slice(block[0].length) };
}

function validDate(value) {
  if (!value || !ISO_DATE.test(value) || !Number.isFinite(Date.parse(value))) return false;
  // Date.parse can roll an impossible day into the following month.
  const day = value.slice(0, 10);
  return new Date(day).toISOString().slice(0, 10) === day;
}

function firstDatedLine(body) {
  for (const line of body.split("\n")) {
    const text = line.trimStart().replace(/^(?:[-+*]|\d+[.)])[ \t]+/, "");
    const candidate = text.split(/\s/, 1)[0].replace(/[,:.;]$/, "");
    if (validDate(candidate)) return candidate;
  }
  return null;
}

function parseLesson(file, text) {
  const { fields, body } = splitFrontMatter(text.replace(/\r\n/g, "\n"));
  const heading = body.match(/^#{1,6}[ \t]+(\S.*)$/m);
  const started = fields.get("started");
  return {
    file,
    title: fields.get("summary") ?? heading?.[1].trim() ?? file.slice(0, -3),
    kind: fields.get("kind") ?? "other",
    date: validDate(started) ? started : firstDatedLine(body),
  };
}

function summarize(items) {
  const counts = new Map();
  let oldestAt = null;
  for (const { kind, date } of items) {
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
    if (date && (oldestAt === null || Date.parse(date) < Date.parse(oldestAt))) oldestAt = date;
  }
  const kinds = [...counts].map(([kind, count]) => ({ kind, count }))
    .sort((a, b) => b.count - a.count || byText(a.kind, b.kind));
  return { count: items.length, kinds, mostCommonKind: kinds[0]?.kind ?? null, oldestAt, items };
}

async function readFolder(folder, { folderWarning, allowMissing = false, ...details }) {
  let files;
  try {
    files = await readdir(folder, { withFileTypes: true });
  } catch (error) {
    const warning = allowMissing && error.code === "ENOENT" ? null : folderWarning;
    return { ...summarize([]), ...details, warning, error: null };
  }
  const names = files.filter((file) => file.isFile() && file.name.endsWith(".md"))
    .map((file) => file.name).sort();
  const items = [];
  let warning = null;
  for (const file of names) {
    let text;
    try {
      text = await readFile(join(folder, file), "utf8");
    } catch {
      warning = "Could not read some lesson files. Check that the Markdown files are readable.";
      text = "";
    }
    items.push(parseLesson(file, text));
  }
  return { ...summarize(items), ...details, warning, error: null };
}

function readSession(setting, expandHome) {
  if (setting === undefined) return null;
  if (!setting || Object.getPrototypeOf(setting) !== Object.prototype ||
      !nonEmptyString(setting.folder) || !nonEmptyString(setting.command)) {
    return { error: "Set sessionLessons in palantir.config.json to an object with a non-empty folder and command." };
  }
  return readFolder(expandHome(setting.folder), { command: setting.command, folderWarning: SESSION_FOLDER_WARNING });
}

export async function readLessons(sessionLessons, { expandHome, isengardHome }) {
  const [session, agent] = await Promise.all([
    readSession(sessionLessons, expandHome),
    readFolder(join(isengardHome(), "lessons", "inbox"), {
      command: "/lesson-review",
      note: AGENT_NOTE,
      folderWarning: AGENT_FOLDER_WARNING,
      allowMissing: true,
    }),
  ]);
  return { session, agent };
}
