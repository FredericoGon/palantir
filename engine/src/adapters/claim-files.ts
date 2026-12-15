import { execFileSync } from "node:child_process";
import {
  linkSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
  rmdirSync,
} from "node:fs";
import { join } from "node:path";
import {
  CLAIM_SCHEMA_VERSION,
  type Claim,
  type ClaimStore,
  type ProcessCheck,
  type ProcessState,
  type StoredClaim,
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

/** The claim as one file in the project's Isengard folder. Files appear whole through a hard link, never in place. */
export function claimFileStore(projectDir: string): ClaimStore {
  const dir = join(projectDir, RECORDS_DIR);
  const file = join(dir, CLAIM_FILE);
  const lock = join(dir, LOCK_DIR);
  let counter = 0;

  const stage = (claim: Claim): string => {
    ensureRecordsDir(projectDir);
    const temp = join(dir, `${CLAIM_FILE}.${String(process.pid)}.${String(counter++)}.tmp`);
    writeFileSync(temp, `${JSON.stringify(claim)}\n`);
    return temp;
  };
  const read = (): StoredClaim | undefined => {
    try {
      const raw = readFileSync(file, "utf8");
      return { raw, claim: parse(raw) };
    } catch {
      return undefined;
    }
  };
  return {
    create(claim) {
      const temp = stage(claim);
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
    replace(expectedRaw, claim) {
      const temp = stage(claim);
      try {
        // Only a holder of the lock removes a claim it found stale, so it cannot remove a winner's new one.
        if (!lockTaken(lock)) return "changed";
        try {
          if (read()?.raw !== expectedRaw) return "changed";
          rmSync(file, { force: true });
          linkSync(temp, file);
          return "replaced";
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "EEXIST") return "changed";
          throw error;
        } finally {
          rmSync(lock, { recursive: true, force: true });
        }
      } finally {
        rmSync(temp, { force: true });
      }
    },
    removeIfSame(claim) {
      const current = read()?.claim;
      if (
        current?.pid !== claim.pid ||
        current.claimedAt !== claim.claimedAt ||
        current.processStart !== claim.processStart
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
