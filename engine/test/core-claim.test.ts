import { describe, expect, it } from "vitest";
import {
  CLAIM_SCHEMA_VERSION,
  isStale,
  refusal,
  takeClaim,
  type Claim,
  type ClaimStore,
  type ProcessCheck,
  type ProcessState,
  type StoredClaim,
} from "../src/core/claim.ts";

const claim = (over: Partial<Claim> = {}): Claim => ({
  schemaVersion: CLAIM_SCHEMA_VERSION,
  pid: 10,
  processStart: "t1",
  command: "run",
  claimedAt: "2026-12-15T09:00:00.000Z",
  ...over,
});
const stored = (c: Claim | undefined): StoredClaim => ({
  raw: c ? JSON.stringify(c) : "garbage",
  claim: c,
});
const processes = (inspect: (pid: number) => ProcessState): ProcessCheck => ({
  inspect,
  self: () => ({ pid: 99, start: "mine" }),
});

function memoryStore(initial?: StoredClaim): ClaimStore & { current: StoredClaim | undefined } {
  const store = {
    current: initial,
    create(c: Claim) {
      if (store.current) return false;
      store.current = stored(c);
      return true;
    },
    read: () => store.current,
    replace(expectedRaw: string, c: Claim) {
      if (store.current?.raw !== expectedRaw) return "changed" as const;
      store.current = stored(c);
      return "replaced" as const;
    },
    removeIfSame(c: Claim) {
      if (store.current?.claim?.pid === c.pid && store.current.claim.claimedAt === c.claimedAt)
        store.current = undefined;
    },
  };
  return store;
}

describe("when a claim is stale", () => {
  it("is stale when its process is gone", () => {
    expect(
      isStale(
        stored(claim()),
        processes(() => ({ state: "gone" })),
      ),
    ).toBe(true);
  });
  it("is stale when the id now belongs to a process that started at another time", () => {
    expect(
      isStale(
        stored(claim()),
        processes(() => ({ state: "alive", start: "t2" })),
      ),
    ).toBe(true);
  });
  it("is live when the process exists with the same start time, or owned by another user (still alive)", () => {
    expect(
      isStale(
        stored(claim()),
        processes(() => ({ state: "alive", start: "t1" })),
      ),
    ).toBe(false);
  });
  it("is live when the start time cannot be read now or was not read when claimed", () => {
    expect(
      isStale(
        stored(claim()),
        processes(() => ({ state: "alive", start: null })),
      ),
    ).toBe(false);
    expect(
      isStale(
        stored(claim({ processStart: null })),
        processes(() => ({ state: "alive", start: "t2" })),
      ),
    ).toBe(false);
  });
  it("is stale when it cannot be read", () => {
    expect(
      isStale(
        stored(undefined),
        processes(() => ({ state: "alive", start: "t1" })),
      ),
    ).toBe(true);
  });
});

describe("taking the claim", () => {
  const alive = processes(() => ({ state: "alive", start: "t1" }));
  const gone = processes(() => ({ state: "gone" }));

  it("takes it when none is there, saying nothing, and gives it up on release", () => {
    const store = memoryStore();
    const result = takeClaim(store, gone, "run", () => new Date("2026-12-15T09:00:00Z"));
    expect(result).toMatchObject({ taken: true, takeover: undefined });
    expect(store.current?.claim).toMatchObject({ pid: 99, processStart: "mine", command: "run" });
    if (result.taken) result.handle.release();
    expect(store.current).toBeUndefined();
  });

  it("is refused while a live claim is held, naming the holder", () => {
    const store = memoryStore(stored(claim({ command: "plan" })));
    expect(takeClaim(store, alive, "run", () => new Date())).toEqual({
      taken: false,
      holder: claim({ command: "plan" }),
    });
  });

  it("takes over a stale claim with one line", () => {
    const store = memoryStore(stored(claim()));
    const result = takeClaim(store, gone, "run", () => new Date());
    expect(result).toMatchObject({
      taken: true,
      takeover: "The last session (pid 10, isengard run) ended without finishing; carrying on.",
    });
  });

  it("takes over a claim that cannot be read", () => {
    const store = memoryStore(stored(undefined));
    expect(takeClaim(store, alive, "run", () => new Date())).toMatchObject({ taken: true });
  });

  it("never removes another's claim", () => {
    const store = memoryStore();
    const first = takeClaim(store, gone, "run", () => new Date("2026-12-15T09:00:00Z"));
    store.current = stored(claim({ pid: 5 }));
    if (first.taken) first.handle.release();
    expect(store.current.claim?.pid).toBe(5);
  });
});

describe("the refusals", () => {
  it("names a session", () => {
    expect(refusal(claim(), "working on f/01", "2026-12-15 09:00")).toBe(
      "A session is running in this project (pid 10, isengard run, since 2026-12-15 09:00, working on f/01). Wait for it or run `isengard stop`.",
    );
  });
  it("names a watch", () => {
    expect(refusal(claim({ command: "watch" }), "", "2026-12-15 09:00")).toBe(
      "A watch is running in this project (pid 10, since 2026-12-15 09:00). Stop it with `isengard stop` first.",
    );
  });
});
