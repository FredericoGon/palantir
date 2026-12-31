import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export interface NumstatEntry {
  readonly added: number | null;
  readonly deleted: number | null;
  readonly path: string;
  readonly oldPath?: string;
}

export interface CommitNumstat {
  readonly commit: string;
  readonly entries: readonly NumstatEntry[];
}

export interface ChangedLinesMeasurement {
  /** Sum of non-excluded additions plus deletions across unique measured commits. */
  readonly lines: number;
  /** True only when every requested commit resolved and was measured. */
  readonly complete: boolean;
}

interface GitObjectInfo {
  readonly type: "commit" | "blob" | "tree" | "tag";
  readonly sha: string;
}

interface CandidateEntry {
  readonly commit: string;
  readonly entry: NumstatEntry;
}

interface AttrBlob {
  readonly path: string;
  readonly sha: string;
}

interface AttrSnapshot {
  readonly blobs: readonly AttrBlob[];
  readonly revisions: string[];
  readonly paths: Set<string>;
}

interface MeasurementContext {
  readonly cwd: string;
  readonly ticketsDir: string;
  readonly isoGitDir: string;
  readonly env: NodeJS.ProcessEnv;
  nextIndex: number;
}

const MAX_GIT_BUFFER = 64 * 1024 * 1024;
const COMMIT_SHA_RE = /^[0-9a-f]{40,64}$/;
const NUMSTAT_ENTRY_RE = /^\n?(\d+|-)\t(\d+|-)\t([\s\S]*)$/;
const BATCH_OBJECT_RE = /^(commit|blob|tree|tag) ([0-9a-f]{40,64})$/;
const VALID_REQUEST_SHA_RE = /^[^\s\0]+$/;
const LOCKFILE_BASENAMES = new Set([
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lockb",
  "bun.lock",
]);

function normalizeExcludedDir(dir: string): string {
  let cleaned = dir;
  while (cleaned.startsWith("./")) cleaned = cleaned.slice(2);
  cleaned = cleaned.replace(/\/+$/, "");
  return cleaned === "." ? "" : cleaned;
}

function isInDir(filePath: string, dir: string): boolean {
  return dir !== "" && (filePath === dir || filePath.startsWith(`${dir}/`));
}

/** Whether a Git path is excluded by the tickets-dir, `.scratch/`, or lockfile rules. */
export function isExcludedChangedPath(filePath: string, ticketsDir: string): boolean {
  if (isInDir(filePath, ".scratch")) return true;
  if (isInDir(filePath, normalizeExcludedDir(ticketsDir))) return true;
  const slash = filePath.lastIndexOf("/");
  const base = slash === -1 ? filePath : filePath.slice(slash + 1);
  return LOCKFILE_BASENAMES.has(base);
}

function parseNumstatToken(
  token: string,
  tokens: readonly string[],
  index: number,
): { readonly entry: NumstatEntry; readonly nextIndex: number } | undefined {
  const match = NUMSTAT_ENTRY_RE.exec(token);
  if (!match) return undefined;
  const addedText = match.at(1);
  const deletedText = match.at(2);
  const rawPath = match.at(3);
  if (addedText === undefined || deletedText === undefined || rawPath === undefined) {
    return undefined;
  }
  const added = addedText === "-" ? null : Number(addedText);
  const deleted = deletedText === "-" ? null : Number(deletedText);
  if (rawPath !== "") return { entry: { added, deleted, path: rawPath }, nextIndex: index };
  const oldPath = tokens.at(index + 1);
  const newPath = tokens.at(index + 2);
  if (oldPath === undefined || newPath === undefined) return undefined;
  return { entry: { added, deleted, path: newPath, oldPath }, nextIndex: index + 2 };
}

/** Parses `git show --numstat -z --format=%H` output into per-commit numstat entries. */
export function parseNumstat(output: string): CommitNumstat[] {
  if (output === "") return [];
  const tokens = output.split("\0");
  const commits: { commit: string; entries: NumstatEntry[] }[] = [];
  let current: { commit: string; entries: NumstatEntry[] } | undefined;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens.at(i) ?? "";
    if (token === "") continue;
    if (COMMIT_SHA_RE.test(token)) {
      current = { commit: token, entries: [] };
      commits.push(current);
      continue;
    }
    if (current === undefined) continue;
    const parsed = parseNumstatToken(token, tokens, i);
    if (parsed !== undefined) {
      current.entries.push(parsed.entry);
      i = parsed.nextIndex;
    }
  }
  return commits;
}

/** Sums additions plus deletions across non-binary, non-excluded, non-generated entries. */
export function sumNumstatEntries(
  entries: readonly NumstatEntry[],
  ticketsDir: string,
  isGenerated?: (entry: NumstatEntry) => boolean,
): number {
  let total = 0;
  for (const entry of entries) {
    if (entry.added === null || entry.deleted === null) continue;
    if (isExcludedChangedPath(entry.path, ticketsDir)) continue;
    if (isGenerated?.(entry) === true) continue;
    total += entry.added + entry.deleted;
  }
  return total;
}

function execGit(
  cwd: string,
  args: readonly string[],
  options?: { readonly input?: string; readonly env?: NodeJS.ProcessEnv },
): string {
  const input = options?.input;
  const env = options?.env;
  return execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: MAX_GIT_BUFFER,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    ...(input === undefined ? {} : { input }),
    ...(env === undefined ? {} : { env }),
  });
}

function parseGitObjectType(value: string | undefined): GitObjectInfo["type"] | undefined {
  if (value === "commit" || value === "blob" || value === "tree" || value === "tag") return value;
  return undefined;
}

function parseBatchObjectLine(line: string): GitObjectInfo | undefined {
  const match = BATCH_OBJECT_RE.exec(line);
  if (!match) return undefined;
  const type = parseGitObjectType(match.at(1));
  const sha = match.at(2);
  return type !== undefined && sha !== undefined ? { type, sha } : undefined;
}

function probeSingleObject(cwd: string, spec: string): GitObjectInfo | undefined {
  try {
    const sha = execGit(cwd, ["rev-parse", "--verify", "--quiet", spec]).trim();
    const type = execGit(cwd, ["cat-file", "-t", sha]).trim();
    return parseBatchObjectLine(`${type} ${sha}`);
  } catch {
    return undefined;
  }
}

function readNormalBatchObjects(
  cwd: string,
  specs: readonly string[],
  found: Map<string, GitObjectInfo>,
): void {
  const out = execGit(cwd, ["cat-file", "--batch-check=%(objecttype) %(objectname)"], {
    input: `${specs.join("\n")}\n`,
  });
  const lines = out.split("\n");
  for (const [index, spec] of specs.entries()) {
    const info = parseBatchObjectLine(lines.at(index) ?? "");
    if (info !== undefined) found.set(spec, info);
  }
}

function batchCheckObjects(cwd: string, specs: readonly string[]): Map<string, GitObjectInfo> {
  const found = new Map<string, GitObjectInfo>();
  const normal: string[] = [];
  const special: string[] = [];
  for (const spec of specs) {
    if (spec.includes("\n") || spec.includes("\r")) special.push(spec);
    else normal.push(spec);
  }
  if (normal.length > 0) readNormalBatchObjects(cwd, normal, found);
  for (const spec of special) {
    const info = probeSingleObject(cwd, spec);
    if (info !== undefined) found.set(spec, info);
  }
  return found;
}

function resolveAvailableCommits(
  cwd: string,
  commitLists: ReadonlyMap<string, readonly string[]>,
): Map<string, string> {
  const candidates: string[] = [];
  const seen = new Set<string>();
  for (const shas of commitLists.values()) {
    for (const sha of shas) {
      if (!VALID_REQUEST_SHA_RE.test(sha) || sha.startsWith("-") || seen.has(sha)) continue;
      seen.add(sha);
      candidates.push(sha);
    }
  }
  const resolved = new Map<string, string>();
  if (candidates.length === 0) return resolved;
  const objects = batchCheckObjects(cwd, candidates);
  for (const [requested, info] of objects) {
    if (info.type === "commit") resolved.set(requested, info.sha);
  }
  return resolved;
}

function entryKey(rev: string, filePath: string): string {
  return `${rev}\0${filePath}`;
}

function collectCandidates(parsed: readonly CommitNumstat[], ticketsDir: string): CandidateEntry[] {
  const candidates: CandidateEntry[] = [];
  for (const item of parsed) {
    for (const entry of item.entries) {
      if (entry.added === null || entry.deleted === null) continue;
      if (entry.added + entry.deleted === 0) continue;
      if (isExcludedChangedPath(entry.path, ticketsDir)) continue;
      candidates.push({ commit: item.commit, entry });
    }
  }
  return candidates;
}

function isPotentialDeletion(entry: NumstatEntry): boolean {
  return entry.oldPath === undefined && entry.added === 0 && (entry.deleted ?? 0) > 0;
}

function resolveAttrRevision(
  commit: string,
  entry: NumstatEntry,
  checked: ReadonlyMap<string, GitObjectInfo>,
): string {
  if (!isPotentialDeletion(entry) || checked.has(`${commit}:${entry.path}`)) return commit;
  const parentInfo = checked.get(`${commit}^1`);
  return parentInfo?.type === "commit" ? parentInfo.sha : commit;
}

function buildAttributeQueries(
  cwd: string,
  candidates: readonly CandidateEntry[],
): {
  readonly revByCandidate: Map<string, string>;
  readonly pathsByRev: Map<string, Set<string>>;
} {
  const checkSpecs = new Set<string>();
  for (const { commit, entry } of candidates) {
    if (!isPotentialDeletion(entry)) continue;
    checkSpecs.add(`${commit}:${entry.path}`);
    checkSpecs.add(`${commit}^1`);
  }
  const checked =
    checkSpecs.size > 0
      ? batchCheckObjects(cwd, [...checkSpecs])
      : new Map<string, GitObjectInfo>();
  const revByCandidate = new Map<string, string>();
  const pathsByRev = new Map<string, Set<string>>();
  for (const { commit, entry } of candidates) {
    const attrRev = resolveAttrRevision(commit, entry, checked);
    revByCandidate.set(entryKey(commit, entry.path), attrRev);
    let paths = pathsByRev.get(attrRev);
    if (paths === undefined) {
      paths = new Set<string>();
      pathsByRev.set(attrRev, paths);
    }
    paths.add(entry.path);
  }
  return { revByCandidate, pathsByRev };
}

function ancestorAttrPaths(filePath: string): string[] {
  const paths = [".gitattributes"];
  let slash = filePath.indexOf("/");
  while (slash !== -1) {
    paths.push(`${filePath.slice(0, slash)}/.gitattributes`);
    slash = filePath.indexOf("/", slash + 1);
  }
  return paths;
}

function groupAttributeSnapshots(
  cwd: string,
  pathsByRev: ReadonlyMap<string, ReadonlySet<string>>,
): AttrSnapshot[] {
  const attrPathsByRev = new Map<string, Set<string>>();
  const specs = new Set<string>();
  for (const [rev, paths] of pathsByRev) {
    const attrPaths = new Set<string>();
    for (const filePath of paths) {
      for (const attrPath of ancestorAttrPaths(filePath)) {
        attrPaths.add(attrPath);
        specs.add(`${rev}:${attrPath}`);
      }
    }
    attrPathsByRev.set(rev, attrPaths);
  }
  const objects = batchCheckObjects(cwd, [...specs]);
  const snapshots = new Map<string, AttrSnapshot>();
  for (const [rev, attrPaths] of attrPathsByRev) {
    const blobs: AttrBlob[] = [];
    for (const attrPath of [...attrPaths].sort()) {
      const info = objects.get(`${rev}:${attrPath}`);
      if (info?.type === "blob") blobs.push({ path: attrPath, sha: info.sha });
    }
    if (blobs.length === 0) continue;
    const key = blobs.map((blob) => `${blob.path}\0${blob.sha}`).join("\0");
    let snapshot = snapshots.get(key);
    if (snapshot === undefined) {
      snapshot = { blobs, revisions: [], paths: new Set<string>() };
      snapshots.set(key, snapshot);
    }
    snapshot.revisions.push(rev);
    for (const filePath of pathsByRev.get(rev) ?? []) snapshot.paths.add(filePath);
  }
  return [...snapshots.values()];
}

function prepareIsolatedGit(cwd: string, isoGitDir: string): NodeJS.ProcessEnv {
  const objectsDir = resolve(
    cwd,
    execGit(cwd, ["rev-parse", "--git-path", "objects"]).replace(/\n$/, ""),
  );
  const objectFormat = execGit(cwd, ["rev-parse", "--show-object-format"]).trim();
  const shallow = resolve(
    cwd,
    execGit(cwd, ["rev-parse", "--git-path", "shallow"]).replace(/\n$/, ""),
  );
  mkdirSync(join(isoGitDir, "refs"));
  writeFileSync(join(isoGitDir, "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(
    join(isoGitDir, "config"),
    `[core]\n\tbare = true\n\trepositoryFormatVersion = 1\n[extensions]\n\tobjectFormat = ${objectFormat}\n`,
  );
  const emptyFile = join(isoGitDir, "empty");
  writeFileSync(emptyFile, "");
  if (existsSync(shallow)) copyFileSync(shallow, join(isoGitDir, "shallow"));

  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.GIT_WORK_TREE;
  delete env.GIT_COMMON_DIR;
  delete env.GIT_PREFIX;
  delete env.GIT_INDEX_FILE;
  delete env.GIT_SHALLOW_FILE;
  delete env.GIT_CONFIG;
  delete env.GIT_CONFIG_PARAMETERS;
  delete env.GIT_ATTR_SOURCE;
  env.GIT_DIR = isoGitDir;
  env.GIT_OBJECT_DIRECTORY = objectsDir;
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_CONFIG_GLOBAL = emptyFile;
  env.GIT_ATTR_NOSYSTEM = "1";
  env.GIT_CONFIG_COUNT = "1";
  env.GIT_CONFIG_KEY_0 = "core.attributesFile";
  env.GIT_CONFIG_VALUE_0 = emptyFile;
  return env;
}

function parseGeneratedCheckAttr(output: string): Set<string> {
  const generated = new Set<string>();
  const parts = output.split("\0");
  for (let i = 0; i + 2 < parts.length; i += 3) {
    const filePath = parts.at(i) ?? "";
    const attr = parts.at(i + 1) ?? "";
    const value = parts.at(i + 2) ?? "";
    if (attr === "linguist-generated" && (value === "set" || value.toLowerCase() === "true")) {
      generated.add(filePath);
    }
  }
  return generated;
}

function evaluateSnapshot(snapshot: AttrSnapshot, ctx: MeasurementContext): Set<string> {
  const indexFile = join(ctx.isoGitDir, `index-${String(ctx.nextIndex)}`);
  ctx.nextIndex += 1;
  const env = { ...ctx.env, GIT_INDEX_FILE: indexFile };
  const indexInput = snapshot.blobs
    .map((blob) => `100644 blob ${blob.sha}\t${blob.path}\0`)
    .join("");
  execGit(ctx.isoGitDir, ["update-index", "-z", "--index-info"], { input: indexInput, env });
  const attrOut = execGit(
    ctx.isoGitDir,
    ["check-attr", "--cached", "--stdin", "-z", "linguist-generated"],
    { input: `${[...snapshot.paths].join("\0")}\0`, env },
  );
  return parseGeneratedCheckAttr(attrOut);
}

function findGeneratedPaths(
  pathsByRev: ReadonlyMap<string, ReadonlySet<string>>,
  ctx: MeasurementContext,
): Set<string> {
  const snapshots = groupAttributeSnapshots(ctx.cwd, pathsByRev);
  const generated = new Set<string>();
  for (const snapshot of snapshots) {
    if (snapshot.paths.size === 0) continue;
    const marked = evaluateSnapshot(snapshot, ctx);
    for (const rev of snapshot.revisions) {
      for (const filePath of marked) generated.add(entryKey(rev, filePath));
    }
  }
  return generated;
}

function measureCommitBatch(
  uniqueShas: readonly string[],
  ctx: MeasurementContext,
): Map<string, number> {
  const numstatOut = execGit(
    ctx.isoGitDir,
    [
      "show",
      "--root",
      "--no-show-signature",
      "--numstat",
      "-z",
      "--format=%H",
      ...uniqueShas,
      "--",
    ],
    { env: ctx.env },
  );
  const parsed = parseNumstat(numstatOut);
  const candidates = collectCandidates(parsed, ctx.ticketsDir);
  const { revByCandidate, pathsByRev } = buildAttributeQueries(ctx.cwd, candidates);
  const generated = findGeneratedPaths(pathsByRev, ctx);
  return sumCommits(parsed, ctx.ticketsDir, revByCandidate, generated);
}

function measureCommitsResilient(
  uniqueShas: readonly string[],
  ctx: MeasurementContext,
): Map<string, number> {
  try {
    return measureCommitBatch(uniqueShas, ctx);
  } catch {
    if (uniqueShas.length <= 1) return new Map<string, number>();
    const mid = Math.floor(uniqueShas.length / 2);
    const left = measureCommitsResilient(uniqueShas.slice(0, mid), ctx);
    const right = measureCommitsResilient(uniqueShas.slice(mid), ctx);
    for (const [sha, count] of right) left.set(sha, count);
    return left;
  }
}

function measureCommits(
  cwd: string,
  uniqueShas: readonly string[],
  ticketsDir: string,
): Map<string, number> {
  const isoGitDir = mkdtempSync(join(tmpdir(), "isengard-numstat-"));
  try {
    const env = prepareIsolatedGit(cwd, isoGitDir);
    const ctx: MeasurementContext = { cwd, ticketsDir, isoGitDir, env, nextIndex: 0 };
    return measureCommitsResilient(uniqueShas, ctx);
  } finally {
    rmSync(isoGitDir, { recursive: true, force: true });
  }
}

function sumCommits(
  parsed: readonly CommitNumstat[],
  ticketsDir: string,
  revByCandidate: ReadonlyMap<string, string>,
  generated: ReadonlySet<string>,
): Map<string, number> {
  const linesByCommit = new Map<string, number>();
  for (const item of parsed) {
    const total = sumNumstatEntries(item.entries, ticketsDir, (entry) => {
      const attrRev = revByCandidate.get(entryKey(item.commit, entry.path)) ?? item.commit;
      return generated.has(entryKey(attrRev, entry.path));
    });
    linesByCommit.set(item.commit, total);
  }
  return linesByCommit;
}

function aggregateCommitList(
  shas: readonly string[],
  resolved: ReadonlyMap<string, string>,
  linesByCommit: ReadonlyMap<string, number>,
): ChangedLinesMeasurement | undefined {
  const seen = new Set<string>();
  let complete = shas.length > 0;
  let sum = 0;
  let measured = 0;
  for (const requested of shas) {
    const fullSha = resolved.get(requested);
    if (fullSha === undefined) {
      complete = false;
      continue;
    }
    const count = linesByCommit.get(fullSha);
    if (count === undefined) {
      complete = false;
      continue;
    }
    if (seen.has(fullSha)) continue;
    seen.add(fullSha);
    sum += count;
    measured += 1;
  }
  return measured > 0 ? { lines: sum, complete } : undefined;
}

/**
 * Measures changed lines for many commit lists in one batched `git show --numstat` read across unique
 * available commits, isolating unreadable commits if a batch fails. Each returned entry records both
 * the measured sum and whether every requested commit resolved and was measured.
 */
export function batchChangedLinesDetailed(
  cwd: string,
  commitLists: ReadonlyMap<string, readonly string[]>,
  ticketsDir: string,
): Map<string, ChangedLinesMeasurement> {
  const totals = new Map<string, ChangedLinesMeasurement>();
  if (commitLists.size === 0) return totals;
  try {
    const resolved = resolveAvailableCommits(cwd, commitLists);
    const uniqueShas = [...new Set(resolved.values())];
    if (uniqueShas.length === 0) return totals;
    const linesByCommit = measureCommits(cwd, uniqueShas, ticketsDir);
    for (const [key, shas] of commitLists) {
      const measurement = aggregateCommitList(shas, resolved, linesByCommit);
      if (measurement !== undefined) totals.set(key, measurement);
    }
  } catch {
    return new Map<string, ChangedLinesMeasurement>();
  }
  return totals;
}

/**
 * Measures changed lines for many commit lists in one batched `git show --numstat` read across unique
 * available commits. Missing commits are skipped quietly; keys with no measurable commits are omitted.
 */
export function batchChangedLines(
  cwd: string,
  commitLists: ReadonlyMap<string, readonly string[]>,
  ticketsDir: string,
): Map<string, number> {
  const totals = new Map<string, number>();
  for (const [key, measurement] of batchChangedLinesDetailed(cwd, commitLists, ticketsDir)) {
    totals.set(key, measurement.lines);
  }
  return totals;
}

/**
 * Sums non-excluded additions plus deletions across unique available commits, returning `null` when
 * none of the requested commits can be measured.
 */
export function countChangedLinesForCommits(
  cwd: string,
  commits: readonly string[],
  ticketsDir: string,
): number | null {
  return batchChangedLines(cwd, new Map([["single", commits]]), ticketsDir).get("single") ?? null;
}
