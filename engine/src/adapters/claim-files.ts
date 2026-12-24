import { execFileSync } from "node:child_process";
import {
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
  rmdirSync,
} from "node:fs";
import { join } from "node:path";
import {
  CLAIM_SCHEMA_VERSION,
  type AtomicStore,
  type Claim,
  type ClaimStore,
  type OwnedRecord,
  type ProcessCheck,
  type ProcessState,
  type StoredRecord,
} from "../core/claim.ts";
import { ensureRecordsDir, RECORDS_DIR } from "../records.ts";

export const CLAIM_FILE = "claim.json";
const LOCK_DIR = "claim.lock";
/** A takeover lock older than this was left by a process that ended inside it. */
const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 5_000;

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function parse(raw: string): Claim | undefined {
  try {
    const value = JSON.parse(raw) as Partial<Claim> | null;
    if (
      value?.schemaVersion === CLAIM_SCHEMA_VERSION &&
      Number.isInteger(value.pid) &&
      (typeof value.processStart === "string" || value.processStart === null) &&
      typeof value.command === "string" &&
      typeof value.claimedAt === "string"
    ) {
      return value as Claim;
    }
  } catch {
    // an unreadable claim is stale
  }
  return undefined;
}

/** Takes the takeover lock, clearing one an ended process left behind; false when it stays held too long. */
function lockTaken(lock: string): boolean {
  const until = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      mkdirSync(lock);
      return true;
    } catch {
      try {
        if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) rmdirSync(lock);
      } catch {
        // gone already
      }
      if (Date.now() > until) return false;
      sleep(10);
    }
  }
}

export interface AtomicFileStoreOptions<T extends OwnedRecord> {
  readonly dir: string;
  readonly fileName: string;
  readonly lockName: string;
  readonly ensureDir: () => void;
  readonly parse: (raw: string) => T | undefined;
  readonly mode?: number | undefined;
}

/** An atomic file-backed store for a process-owned claim or hold. Files appear whole through a hard link or rename. */
export function atomicFileStore<T extends OwnedRecord>(
  options: AtomicFileStoreOptions<T>,
): AtomicStore<T> {
  const { dir, fileName, lockName, ensureDir, parse: parseRecord, mode } = options;
  const file = join(dir, fileName);
  const lock = join(dir, lockName);
  let counter = 0;

  const stage = (record: T): string => {
    ensureDir();
    const temp = join(dir, `${fileName}.${String(process.pid)}.${String(counter++)}.tmp`);
    writeFileSync(temp, `${JSON.stringify(record)}\n`, mode !== undefined ? { mode } : undefined);
    return temp;
  };
  const read = (): StoredRecord<T> | undefined => {
    try {
      const raw = readFileSync(file, "utf8");
      return { raw, claim: parseRecord(raw) };
    } catch {
      return undefined;
    }
  };
  return {
    create(record) {
      const temp = stage(record);
      try {
        linkSync(temp, file);
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
        throw error;
      } finally {
        rmSync(temp, { force: true });
      }
    },
    read,
    replace(expectedRaw, record) {
      const temp = stage(record);
      try {
        // Only a holder of the lock removes a record it found stale, so it cannot remove a winner's new one.
        if (!lockTaken(lock)) return "changed";
        try {
          if (read()?.raw !== expectedRaw) return "changed";
          // In one step, so that no moment without a record lets another process create its own.
          renameSync(temp, file);
          return "replaced";
        } finally {
          rmSync(lock, { recursive: true, force: true });
        }
      } finally {
        rmSync(temp, { force: true });
      }
    },
    removeIfSame(record) {
      const current = read()?.claim;
      if (
        current?.pid !== record.pid ||
        current.claimedAt !== record.claimedAt ||
        current.processStart !== record.processStart
      )
        return;
      try {
        unlinkSync(file);
      } catch {
        // already gone
      }
    },
  };
}

/** The claim as one file in the project's Isengard folder. Files appear whole through a hard link or a rename, never in place. */
export function claimFileStore(projectDir: string): ClaimStore {
  return atomicFileStore<Claim>({
    dir: join(projectDir, RECORDS_DIR),
    fileName: CLAIM_FILE,
    lockName: LOCK_DIR,
    ensureDir: () => {
      ensureRecordsDir(projectDir);
    },
    parse,
  });
}

/** When a process started, in a form that stays the same for that process whatever the locale, zone or clock. */
export function processStart(pid: number): string | null {
  try {
    if (process.platform === "linux") {
      const stat = readFileSync(`/proc/${String(pid)}/stat`, "utf8");
      // The name in field 2 may hold spaces and brackets, so count from its closing bracket: starttime is field 22.
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      const ticks = fields[19];
      const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
      return ticks && /^\d+$/.test(ticks) ? `${boot}:${ticks}` : null;
    }
    const out = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return out === "" ? null : out;
  } catch {
    return null;
  }
}

export const realProcesses: ProcessCheck = {
  inspect(pid): ProcessState {
    try {
      process.kill(pid, 0);
    } catch (error) {
      // A process of another user exists all the same.
      if ((error as NodeJS.ErrnoException).code !== "EPERM") return { state: "gone" };
    }
    return { state: "alive", start: processStart(pid) };
  },
  self: () => ({ pid: process.pid, start: processStart(process.pid) }),
};
