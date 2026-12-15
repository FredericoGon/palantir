import { CLAIM_SCHEMA_VERSION, type ClaimCommand } from "../src/core/claim.ts";
import { claimFileStore, realProcesses } from "../src/adapters/claim-files.ts";

/** Makes `pid` (this process by default) hold the project's claim, as a session or watch of it would. */
export function holdClaim(dir: string, command: ClaimCommand, pid = process.pid): void {
  const state = realProcesses.inspect(pid);
  const created = claimFileStore(dir).create({
    schemaVersion: CLAIM_SCHEMA_VERSION,
    pid,
    processStart: state.state === "alive" ? state.start : null,
    command,
    claimedAt: new Date().toISOString(),
  });
  if (!created) throw new Error("The project already has a claim.");
}
