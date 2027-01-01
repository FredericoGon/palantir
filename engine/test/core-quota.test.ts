import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  antigravityLimitGroup,
  antigravityModelGroup,
  checkQuota,
  checkRestartQuota,
  chooseModel,
  defaultAntigravitySecondModel,
  evaluateFixerAdvisory,
  formatLocalDateTime,
  formatModelSwitchLine,
  type HitLimit,
  type ProviderQuotaReading,
  type QuotaLimit,
} from "../src/core/quota.ts";

const NOW = new Date("2026-12-15T15:00:00.000Z");
const FUTURE_EARLY = "2026-12-15T18:00:00.000Z";
const FUTURE_LATE = "2026-12-20T22:00:00.000Z";
const PAST = "2026-12-15T14:00:00.000Z";

const limit = (over: Partial<QuotaLimit> = {}): QuotaLimit => ({
  label: "5-hour",
  remaining: 0.5,
  resetsAt: FUTURE_EARLY,
  readAt: "2026-12-15T14:30:00.000Z",
  ...over,
});

const reading = (
  provider: string,
  limits: readonly QuotaLimit[],
  unknown?: string,
): ProviderQuotaReading => ({
  provider,
  limits,
  ...(unknown !== undefined ? { unknown } : {}),
});

const hit = (over: Partial<HitLimit> = {}): HitLimit => ({
  provider: "claude-code",
  model: "opus",
  limit: "5-hour",
  resetsAt: FUTURE_EARLY,
  hitAt: "2026-12-15T14:45:00.000Z",
  session: "session-1",
  ...over,
});

describe("Antigravity model and limit groups", () => {
  it.each([
    ["gemini-4-neon-high", "gemini"],
    ["gemini-4-carbon-high", "gemini"],
    ["claude-sonnet-5-5-medium", "claude-and-gpt"],
    ["claude-opus-5-5-medium", "claude-and-gpt"],
    ["gpt-5-high", "claude-and-gpt"],
    ["orchestrator-neon", undefined],
    ["", undefined],
    [null, undefined],
  ] as const)("places model %j in group %j", (model, expected) => {
    expect(antigravityModelGroup(model)).toBe(expected);
  });

  it.each([
    ["Gemini Models", "gemini"],
    ["Claude and GPT models", "claude-and-gpt"],
    ["gemini", "gemini"],
    ["claude-and-gpt", "claude-and-gpt"],
    ["Other Models", undefined],
    [undefined, undefined],
  ] as const)("maps limit group %j to %j", (group, expected) => {
    expect(antigravityLimitGroup(group)).toBe(expected);
  });
});

describe("checkQuota: thresholds and unknowns", () => {
  it("reports a low limit with the spec wording and local reset time", () => {
    const result = checkQuota({
      provider: "claude-code",
      model: "opus",
      minQuotaPercent: 10,
      now: NOW,
      quota: reading("claude-code", [limit({ label: "5-hour", remaining: 0.04 })]),
    });
    expect(result).toEqual({
      ok: false,
      low: {
        provider: "claude-code",
        limit: "5-hour",
        remaining: 0.04,
        remainingPercent: 4,
        minQuotaPercent: 10,
        resetsAt: FUTURE_EARLY,
        reason: `claude-code's 5-hour is at 4% (minimum 10%), resets ${formatLocalDateTime(FUTURE_EARLY)}`,
      },
    });
  });

  it("treats exactly the minimum as enough, including float boundary values", () => {
    for (const [minQuotaPercent, remaining] of [
      [10, 0.1],
      [29, 0.29],
      [100, 1],
    ] as const) {
      expect(
        checkQuota({
          provider: "claude-code",
          model: "opus",
          minQuotaPercent,
          now: NOW,
          quota: reading("claude-code", [limit({ remaining })]),
        }),
      ).toEqual({ ok: true });
    }
  });

  it("turns the check off when minQuotaPercent is 0", () => {
    expect(
      checkQuota({
        provider: "claude-code",
        model: "opus",
        minQuotaPercent: 0,
        now: NOW,
        quota: reading("claude-code", [limit({ remaining: 0 })]),
        hitLimits: [hit()],
        currentSession: "session-1",
      }),
    ).toEqual({ ok: true });
  });
});

describe("checkQuota: unknowns and Claude Code limits", () => {
  it("never holds a ticket back for an unknown figure, unreadable provider, or past reset", () => {
    expect(
      checkQuota({
        provider: "claude-code",
        model: "opus",
        minQuotaPercent: 10,
        now: NOW,
        quota: reading("claude-code", [limit({ remaining: null })]),
      }),
    ).toEqual({ ok: true });

    expect(
      checkQuota({
        provider: "claude-code",
        model: "opus",
        minQuotaPercent: 10,
        now: NOW,
        quota: reading("claude-code", [], "no limit event seen"),
      }),
    ).toEqual({ ok: true });

    expect(
      checkQuota({
        provider: "claude-code",
        model: "opus",
        minQuotaPercent: 10,
        now: NOW,
        quota: undefined,
      }),
    ).toEqual({ ok: true });

    expect(
      checkQuota({
        provider: "claude-code",
        model: "opus",
        minQuotaPercent: 10,
        now: NOW,
        quota: reading("claude-code", [limit({ remaining: 0.02, resetsAt: PAST })]),
      }),
    ).toEqual({ ok: true });

    expect(
      checkQuota({
        provider: "claude-code",
        model: "opus",
        minQuotaPercent: 10,
        now: NOW,
        quota: reading("claude-code", [limit({ remaining: 0.02, resetsAt: NOW.toISOString() })]),
      }),
    ).toEqual({ ok: true });
  });

  it("checks all limits reported by Claude Code", () => {
    const result = checkQuota({
      provider: "claude-code",
      model: "sonnet",
      minQuotaPercent: 10,
      now: NOW,
      quota: reading("claude-code", [
        limit({ label: "5-hour", remaining: 0.8, resetsAt: FUTURE_EARLY }),
        limit({ label: "7-day", remaining: 0.05, resetsAt: FUTURE_LATE }),
      ]),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.low.limit).toBe("7-day");
      expect(result.low.remainingPercent).toBe(5);
    }
  });
});

describe("checkQuota: Antigravity model groups", () => {
  const agyQuota = reading("antigravity", [
    limit({
      label: "Gemini Models: Five Hour Limit Remaining",
      group: "Gemini Models",
      remaining: 0.9,
      resetsAt: FUTURE_EARLY,
    }),
    limit({
      label: "Claude and GPT models: Five Hour Limit Remaining",
      group: "Claude and GPT models",
      remaining: 0.03,
      resetsAt: FUTURE_EARLY,
    }),
  ]);

  it("checks only the limits of the model's group", () => {
    expect(
      checkQuota({
        provider: "antigravity",
        model: "gemini-4-neon-high",
        minQuotaPercent: 10,
        now: NOW,
        quota: agyQuota,
      }),
    ).toEqual({ ok: true });

    for (const model of ["claude-sonnet-5-5-medium", "gpt-5-medium"]) {
      const result = checkQuota({
        provider: "antigravity",
        model,
        minQuotaPercent: 10,
        now: NOW,
        quota: agyQuota,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.low.limit).toBe("Claude and GPT models: Five Hour Limit Remaining");
      }
    }
  });

  it("ignores limits without a group field instead of parsing their label", () => {
    const withoutGroup = reading("antigravity", [
      limit({
        label: "Claude and GPT models: Five Hour Limit Remaining",
        remaining: 0.01,
        resetsAt: FUTURE_EARLY,
      }),
    ]);
    expect(
      checkQuota({
        provider: "antigravity",
        model: "claude-sonnet-5-5-medium",
        minQuotaPercent: 10,
        now: NOW,
        quota: withoutGroup,
      }),
    ).toEqual({ ok: true });
  });

  it("never holds back a model with no known group", () => {
    expect(
      checkQuota({
        provider: "antigravity",
        model: "custom-model",
        minQuotaPercent: 10,
        now: NOW,
        quota: agyQuota,
        hitLimits: [
          hit({
            provider: "antigravity",
            model: "claude-sonnet-5-5-medium",
            limit: "5-hour third-party",
          }),
        ],
        currentSession: "session-1",
      }),
    ).toEqual({ ok: true });
  });
});

describe("checkQuota: multiple low limits", () => {
  it("reports the low limit that resets last", () => {
    const result = checkQuota({
      provider: "claude-code",
      model: "opus",
      minQuotaPercent: 10,
      now: NOW,
      quota: reading("claude-code", [
        limit({ label: "5-hour", remaining: 0.01, resetsAt: FUTURE_EARLY }),
        limit({ label: "7-day", remaining: 0.08, resetsAt: FUTURE_LATE }),
      ]),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.low.limit).toBe("7-day");
      expect(result.low.resetsAt).toBe(FUTURE_LATE);
      expect(result.low.reason).toBe(
        `claude-code's 7-day is at 8% (minimum 10%), resets ${formatLocalDateTime(FUTURE_LATE)}`,
      );
    }
  });

  it("reports an unknown reset time when any low limit has none", () => {
    const result = checkQuota({
      provider: "claude-code",
      model: "opus",
      minQuotaPercent: 10,
      now: NOW,
      quota: reading("claude-code", [
        limit({ label: "5-hour", remaining: 0.05, resetsAt: FUTURE_LATE }),
        limit({ label: "7-day", remaining: 0.02, resetsAt: null }),
      ]),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.low.resetsAt).toBeNull();
      expect(result.low.reason).toBe(
        "claude-code's 7-day is at 2% (minimum 10%), reset time unknown",
      );
    }
  });
});

describe("checkQuota: limits a run has hit", () => {
  it("counts a hit limit with a reset time as used up until it resets, also in later sessions", () => {
    const staleReading = reading("claude-code", [
      limit({
        label: "5-hour",
        remaining: 0.4,
        resetsAt: FUTURE_EARLY,
        readAt: "2026-12-15T14:30:00.000Z",
      }),
    ]);

    const beforeReset = checkQuota({
      provider: "claude-code",
      model: "sonnet",
      minQuotaPercent: 10,
      now: NOW,
      quota: staleReading,
      hitLimits: [
        hit({
          hitAt: "2026-12-15T14:45:00.000Z",
          resetsAt: FUTURE_EARLY,
          session: "older-session",
        }),
      ],
      currentSession: "new-session",
    });
    expect(beforeReset.ok).toBe(false);
    if (!beforeReset.ok) {
      expect(beforeReset.low.limit).toBe("5-hour");
      expect(beforeReset.low.remainingPercent).toBe(0);
      expect(beforeReset.low.resetsAt).toBe(FUTURE_EARLY);
    }

    const afterReset = checkQuota({
      provider: "claude-code",
      model: "sonnet",
      minQuotaPercent: 10,
      now: new Date(FUTURE_EARLY),
      quota: reading("claude-code", [
        limit({ label: "5-hour", remaining: 0.4, resetsAt: FUTURE_EARLY }),
      ]),
      hitLimits: [
        hit({
          hitAt: "2026-12-15T14:45:00.000Z",
          resetsAt: FUTURE_EARLY,
          session: "older-session",
        }),
      ],
      currentSession: "new-session",
    });
    expect(afterReset).toEqual({ ok: true });
  });

  it("counts a hit limit without a reset time only until the current session ends", () => {
    const sameSession = checkQuota({
      provider: "claude-code",
      model: "opus",
      minQuotaPercent: 10,
      now: NOW,
      quota: reading("claude-code", [], "no figure"),
      hitLimits: [hit({ resetsAt: null, session: "session-1" })],
      currentSession: "session-1",
    });
    expect(sameSession.ok).toBe(false);
    if (!sameSession.ok) {
      expect(sameSession.low.resetsAt).toBeNull();
      expect(sameSession.low.reason).toBe(
        "claude-code's 5-hour is at 0% (minimum 10%), reset time unknown",
      );
    }

    const laterSession = checkQuota({
      provider: "claude-code",
      model: "opus",
      minQuotaPercent: 10,
      now: NOW,
      quota: reading("claude-code", [], "no figure"),
      hitLimits: [hit({ resetsAt: null, session: "session-1" })],
      currentSession: "session-2",
    });
    expect(laterSession).toEqual({ ok: true });
  });
});

describe("checkQuota: hit limit precedence and model groups", () => {
  it("lets a newer reading of that limit take precedence over the hit", () => {
    const newerReading = reading("claude-code", [
      limit({
        label: "5-hour",
        remaining: 0.5,
        resetsAt: FUTURE_EARLY,
        readAt: "2026-12-15T14:50:00.000Z",
      }),
    ]);
    expect(
      checkQuota({
        provider: "claude-code",
        model: "opus",
        minQuotaPercent: 10,
        now: NOW,
        quota: newerReading,
        hitLimits: [
          hit({ hitAt: "2026-12-15T14:45:00.000Z", resetsAt: FUTURE_EARLY, session: "session-1" }),
        ],
        currentSession: "session-1",
      }),
    ).toEqual({ ok: true });
  });

  it("does not let a reading at the exact same timestamp as the hit override it", () => {
    const sameTimeReading = reading("claude-code", [
      limit({
        label: "5-hour",
        remaining: 0.5,
        resetsAt: FUTURE_EARLY,
        readAt: "2026-12-15T14:45:00.000Z",
      }),
    ]);
    const result = checkQuota({
      provider: "claude-code",
      model: "opus",
      minQuotaPercent: 10,
      now: NOW,
      quota: sameTimeReading,
      hitLimits: [
        hit({ hitAt: "2026-12-15T14:45:00.000Z", resetsAt: FUTURE_EARLY, session: "session-1" }),
      ],
      currentSession: "session-1",
    });
    expect(result.ok).toBe(false);
  });
});

const CLAUDE_CHECK = { provider: "claude-code", model: "opus", minQuotaPercent: 10, now: NOW };
const NEWER_READ = "2026-12-15T14:50:00.000Z";

describe("checkQuota: provider isolation", () => {
  it("ignores another provider's active hit", () => {
    expect(
      checkQuota({
        ...CLAUDE_CHECK,
        quota: undefined,
        hitLimits: [hit({ provider: "codex" })],
      }),
    ).toEqual({ ok: true });
  });

  it("ignores another provider's low reading", () => {
    expect(
      checkQuota({
        ...CLAUDE_CHECK,
        quota: reading("codex", [limit({ remaining: 0.02 })]),
      }),
    ).toEqual({ ok: true });
  });
});

describe("checkQuota: matching hits to readings", () => {
  it("keeps a weekly hit after a newer 5-hour reading", () => {
    const result = checkQuota({
      ...CLAUDE_CHECK,
      quota: reading("claude-code", [limit({ readAt: NEWER_READ })]),
      hitLimits: [hit({ limit: "weekly", resetsAt: FUTURE_LATE })],
    });
    expect(result).toMatchObject({ ok: false, low: { limit: "weekly", remaining: 0 } });
  });

  it.each([
    ["weekly", "7-day", FUTURE_LATE],
    ["five hour", "5-hour", FUTURE_EARLY],
  ])("lets a newer %s reading supersede a %s hit", (label, hitLabel, resetsAt) => {
    expect(
      checkQuota({
        ...CLAUDE_CHECK,
        quota: reading("claude-code", [limit({ label, resetsAt, readAt: NEWER_READ })]),
        hitLimits: [hit({ limit: hitLabel, resetsAt })],
      }),
    ).toEqual({ ok: true });
  });

  it("reports an unnamed hit under the limit with the matching reset", () => {
    const unnamedHit = { ...hit() };
    delete unnamedHit.limit;
    const result = checkQuota({
      ...CLAUDE_CHECK,
      quota: reading("claude-code", [limit({ label: "5-hour" })]),
      hitLimits: [unnamedHit],
    });
    expect(result).toMatchObject({ ok: false, low: { limit: "5-hour", remaining: 0 } });
  });

  it("reports a newer hit in place of an older low reading with an unknown reset", () => {
    const result = checkQuota({
      ...CLAUDE_CHECK,
      quota: reading("claude-code", [limit({ remaining: 0.04, resetsAt: null })]),
      hitLimits: [hit()],
    });
    expect(result).toMatchObject({
      ok: false,
      low: { limit: "5-hour", remaining: 0, resetsAt: FUTURE_EARLY },
    });
  });
});

describe("checkQuota: ties between low limits", () => {
  it.each([
    { resetKind: "unknown", resetsAt: null },
    { resetKind: "the same", resetsAt: FUTURE_EARLY },
  ])("reports the lowest remaining limit when resets are $resetKind", ({ resetsAt }) => {
    const lowest = limit({ label: "5-hour", remaining: 0.02, resetsAt });
    const higher = limit({ label: "7-day", remaining: 0.08, resetsAt });

    for (const limits of [
      [lowest, higher],
      [higher, lowest],
    ]) {
      const result = checkQuota({ ...CLAUDE_CHECK, quota: reading("claude-code", limits) });
      expect(result).toMatchObject({ ok: false, low: { limit: "5-hour", remaining: 0.02 } });
    }
  });
});

it("reports 9.6% below a 10% minimum as 9%", () => {
  const result = checkQuota({
    ...CLAUDE_CHECK,
    quota: reading("claude-code", [limit({ remaining: 0.096, resetsAt: null })]),
  });
  expect(result).toMatchObject({
    ok: false,
    low: {
      remainingPercent: 9,
      reason: "claude-code's 5-hour is at 9% (minimum 10%), reset time unknown",
    },
  });
});

it("formats the reset date and time in Asia/Kolkata", () => {
  const quotaModule = new URL("../src/core/quota.ts", import.meta.url).href;
  const script = `import { formatLocalDateTime } from ${JSON.stringify(quotaModule)};
console.log(formatLocalDateTime("2026-12-15T18:00:00.000Z"));`;
  const formatted = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    env: { ...process.env, TZ: "Asia/Kolkata" },
    encoding: "utf8",
  });
  expect(formatted.trim()).toBe("2026-12-15 23:30");
});

describe("checkQuota: Antigravity hit limits", () => {
  it("scopes Antigravity hit limits to the model group they apply to", () => {
    const agyHit = hit({
      provider: "antigravity",
      model: "claude-sonnet-5-5-medium",
      limit: "5-hour third-party",
      resetsAt: FUTURE_EARLY,
    });
    expect(
      checkQuota({
        provider: "antigravity",
        model: "gemini-4-neon-high",
        minQuotaPercent: 10,
        now: NOW,
        quota: reading("antigravity", [], "offline"),
        hitLimits: [agyHit],
      }),
    ).toEqual({ ok: true });

    const forGpt = checkQuota({
      provider: "antigravity",
      model: "gpt-5-high",
      minQuotaPercent: 10,
      now: NOW,
      quota: reading("antigravity", [], "offline"),
      hitLimits: [agyHit],
    });
    expect(forGpt.ok).toBe(false);
    if (!forGpt.ok) {
      expect(forGpt.low.limit).toBe("5-hour third-party");
      expect(forGpt.low.remainingPercent).toBe(0);
    }
  });

  it("handles an unnamed Antigravity hit and lets a newer full group reading supersede it", () => {
    const unnamedHit: HitLimit = {
      provider: "antigravity",
      model: "gemini-4-neon-high",
      resetsAt: FUTURE_EARLY,
      hitAt: "2026-12-15T14:45:00.000Z",
      session: "session-1",
    };
    const withoutNewer = checkQuota({
      provider: "antigravity",
      model: "gemini-4-carbon-high",
      minQuotaPercent: 10,
      now: NOW,
      quota: reading("antigravity", [], "offline"),
      hitLimits: [unnamedHit],
    });
    expect(withoutNewer.ok).toBe(false);
    if (!withoutNewer.ok) {
      expect(withoutNewer.low.limit).toBe("limit");
      expect(withoutNewer.low.resetsAt).toBe(FUTURE_EARLY);
    }

    const withNewer = checkQuota({
      provider: "antigravity",
      model: "gemini-4-carbon-high",
      minQuotaPercent: 10,
      now: NOW,
      quota: reading("antigravity", [
        limit({
          label: "Gemini Models: Five Hour Limit Remaining",
          group: "Gemini Models",
          remaining: 0.8,
          resetsAt: FUTURE_EARLY,
          readAt: "2026-12-15T14:50:00.000Z",
        }),
      ]),
      hitLimits: [unnamedHit],
    });
    expect(withNewer).toEqual({ ok: true });
  });
});

const AGY_LOW_THIRD_PARTY = reading("antigravity", [
  limit({
    label: "Gemini Models: Weekly Limit Remaining",
    group: "Gemini Models",
    remaining: 0.94,
    resetsAt: FUTURE_LATE,
  }),
  limit({
    label: "Claude and GPT models: Five Hour Limit Remaining",
    group: "Claude and GPT models",
    remaining: 0.04,
    resetsAt: FUTURE_EARLY,
  }),
  limit({
    label: "Claude and GPT models: Weekly Limit Remaining",
    group: "Claude and GPT models",
    remaining: 0.08,
    resetsAt: FUTURE_LATE,
  }),
]);

describe("evaluateFixerAdvisory: low limits", () => {
  it("returns the model, binding limit and display percentage when below minimum", () => {
    expect(
      evaluateFixerAdvisory({
        provider: "antigravity",
        model: "claude-opus-5-5-medium",
        minQuotaPercent: 10,
        now: NOW,
        quota: AGY_LOW_THIRD_PARTY,
      }),
    ).toEqual({
      model: "claude-opus-5-5-medium",
      limit: "Claude and GPT models: Weekly Limit Remaining",
      remainingPercent: 8,
    });
  });

  it("uses checkQuota display rounding for values just below the minimum", () => {
    expect(
      evaluateFixerAdvisory({
        provider: "claude-code",
        model: "opus",
        minQuotaPercent: 10,
        now: NOW,
        quota: reading("claude-code", [limit({ label: "5-hour", remaining: 0.096 })]),
      }),
    ).toEqual({
      model: "opus",
      limit: "5-hour",
      remainingPercent: 9,
    });
  });
});

describe("evaluateFixerAdvisory: no advisory cases", () => {
  it("returns undefined at the minimum, for zero minimum, or without a model", () => {
    const lowClaude = reading("claude-code", [limit({ label: "5-hour", remaining: 0.05 })]);
    const atMinClaude = reading("claude-code", [limit({ label: "5-hour", remaining: 0.1 })]);

    expect(
      evaluateFixerAdvisory({
        provider: "claude-code",
        model: "opus",
        minQuotaPercent: 10,
        now: NOW,
        quota: atMinClaude,
      }),
    ).toBeUndefined();
    expect(
      evaluateFixerAdvisory({
        provider: "claude-code",
        model: "opus",
        minQuotaPercent: 0,
        now: NOW,
        quota: lowClaude,
      }),
    ).toBeUndefined();
    expect(
      evaluateFixerAdvisory({
        provider: "claude-code",
        model: undefined,
        minQuotaPercent: 10,
        now: NOW,
        quota: lowClaude,
      }),
    ).toBeUndefined();
  });

  it("returns undefined for unrelated model groups, unknown, unavailable, or expired readings", () => {
    const cases: [string | undefined, ProviderQuotaReading | undefined][] = [
      ["gemini-4-neon-high", AGY_LOW_THIRD_PARTY],
      [
        "claude-opus-5-5-medium",
        reading("antigravity", [limit({ group: "Claude and GPT models", remaining: null })]),
      ],
      ["claude-opus-5-5-medium", reading("antigravity", [], "not signed in")],
      ["claude-opus-5-5-medium", undefined],
      [
        "claude-opus-5-5-medium",
        reading("antigravity", [
          limit({ group: "Claude and GPT models", remaining: 0.05, resetsAt: PAST }),
        ]),
      ],
    ];
    for (const [model, quota] of cases) {
      expect(
        evaluateFixerAdvisory({
          provider: "antigravity",
          model,
          minQuotaPercent: 10,
          now: NOW,
          quota,
        }),
      ).toBeUndefined();
    }
  });
});

describe("evaluateFixerAdvisory: Antigravity second model", () => {
  it("omits the advisory when only the usual model is low and secondModel has enough quota", () => {
    expect(
      evaluateFixerAdvisory({
        provider: "antigravity",
        model: "claude-opus-5-5-medium",
        secondModel: "gemini-4-neon-high",
        minQuotaPercent: 10,
        now: NOW,
        quota: AGY_LOW_THIRD_PARTY,
      }),
    ).toBeUndefined();
    expect(
      evaluateFixerAdvisory({
        provider: "antigravity",
        model: "gemini-4-neon-high",
        secondModel: "claude-opus-5-5-medium",
        minQuotaPercent: 10,
        now: NOW,
        quota: reading("antigravity", [
          limit({
            label: "Gemini Models: Weekly Limit Remaining",
            group: "Gemini Models",
            remaining: 0.04,
            resetsAt: FUTURE_LATE,
          }),
          limit({
            label: "Claude and GPT models: Weekly Limit Remaining",
            group: "Claude and GPT models",
            remaining: 0.6,
            resetsAt: FUTURE_LATE,
          }),
        ]),
      }),
    ).toBeUndefined();
  });

  it("returns the advisory when both Antigravity fixer models are low, picking the earlier reset", () => {
    const bothLow = reading("antigravity", [
      limit({
        label: "Gemini Models: Five Hour Limit Remaining",
        group: "Gemini Models",
        remaining: 0.04,
        resetsAt: FUTURE_EARLY,
      }),
      limit({
        label: "Claude and GPT models: Weekly Limit Remaining",
        group: "Claude and GPT models",
        remaining: 0.02,
        resetsAt: FUTURE_LATE,
      }),
    ]);
    expect(
      evaluateFixerAdvisory({
        provider: "antigravity",
        model: "claude-opus-5-5-medium",
        secondModel: "gemini-4-neon-high",
        minQuotaPercent: 10,
        now: NOW,
        quota: bothLow,
      }),
    ).toEqual({
      model: "claude-opus-5-5-medium",
      limit: "Gemini Models: Five Hour Limit Remaining",
      remainingPercent: 4,
    });
  });
});

const AGY_CLAUDE_LOW = reading("antigravity", [
  limit({
    label: "Gemini Models: Five Hour Limit Remaining",
    group: "Gemini Models",
    remaining: 0.42,
    resetsAt: FUTURE_EARLY,
  }),
  limit({
    label: "Claude and GPT models: Weekly Limit Remaining",
    group: "Claude and GPT models",
    remaining: 0.03,
    resetsAt: FUTURE_LATE,
  }),
]);

const AGY_GEMINI_LOW = reading("antigravity", [
  limit({
    label: "Gemini Models: Five Hour Limit Remaining",
    group: "Gemini Models",
    remaining: 0.04,
    resetsAt: FUTURE_EARLY,
  }),
  limit({
    label: "Claude and GPT models: Weekly Limit Remaining",
    group: "Claude and GPT models",
    remaining: 0.55,
    resetsAt: FUTURE_LATE,
  }),
]);

describe("defaultAntigravitySecondModel", () => {
  it.each([
    ["implementer", "claude-sonnet-5-5-medium", "gemini-4-neon-high"],
    ["reviewer", "gpt-5-high", "gemini-4-neon-high"],
    ["implementer", "gemini-4-neon-high", "claude-sonnet-5-5-medium"],
    ["reviewer", "gemini-4-carbon-high", "claude-sonnet-5-5-medium"],
    ["planner", "claude-opus-5-5-medium", "gemini-4-neon-high"],
    ["fixer", "claude-opus-5-5-medium", "gemini-4-neon-high"],
    ["merger", "gpt-5-high", "gemini-4-neon-high"],
    ["planner", "gemini-4-neon-high", "claude-opus-5-5-medium"],
    ["fixer", "gemini-4-neon-high", "claude-opus-5-5-medium"],
    ["merger", "gemini-4-carbon-high", "claude-opus-5-5-medium"],
    ["architect", "claude-sonnet-5-5-medium", undefined],
    ["implementer", "custom-model", undefined],
    ["implementer", null, undefined],
  ] as const)("maps (%j, %j) to %j", (role, usualModel, expected) => {
    expect(defaultAntigravitySecondModel(role, usualModel)).toBe(expected);
  });
});

const AGY_LOW_BOTH = reading("antigravity", [
  limit({
    label: "Gemini Models: Five Hour Limit Remaining",
    group: "Gemini Models",
    remaining: 0.01,
    resetsAt: FUTURE_EARLY,
  }),
  limit({
    label: "Claude and GPT models: Five Hour Limit Remaining",
    group: "Claude and GPT models",
    remaining: 0.01,
    resetsAt: FUTURE_EARLY,
  }),
]);

describe("chooseModel: usual model wins", () => {
  it("keeps the usual model when it has enough quota, is at exact minimum, or is unknown", () => {
    const exactMin = reading("antigravity", [
      limit({
        label: "Claude and GPT models: Five Hour Limit Remaining",
        group: "Claude and GPT models",
        remaining: 0.1,
        resetsAt: FUTURE_EARLY,
      }),
    ]);
    const unknown = reading("antigravity", [
      limit({
        label: "Claude and GPT models: Five Hour Limit Remaining",
        group: "Claude and GPT models",
        remaining: null,
        resetsAt: FUTURE_EARLY,
      }),
    ]);
    for (const quota of [AGY_GEMINI_LOW, exactMin, unknown, undefined]) {
      expect(
        chooseModel({
          provider: "antigravity",
          model: "claude-sonnet-5-5-medium",
          secondModel: "gemini-4-neon-high",
          minQuotaPercent: 10,
          now: NOW,
          quota,
        }),
      ).toEqual({ ok: true, model: "claude-sonnet-5-5-medium" });
    }
  });
});

describe("chooseModel: guards and refusals without switching", () => {
  it("never switches when minQuotaPercent is 0 or the usual model has no known group", () => {
    expect(
      chooseModel({
        provider: "antigravity",
        model: "claude-sonnet-5-5-medium",
        secondModel: "gemini-4-neon-high",
        minQuotaPercent: 0,
        now: NOW,
        quota: AGY_CLAUDE_LOW,
        hitLimits: [
          hit({
            provider: "antigravity",
            model: "claude-sonnet-5-5-medium",
            limit: "5-hour third-party",
          }),
        ],
      }),
    ).toEqual({ ok: true, model: "claude-sonnet-5-5-medium" });

    expect(
      chooseModel({
        provider: "antigravity",
        model: "custom-model",
        secondModel: "gemini-4-neon-high",
        minQuotaPercent: 10,
        now: NOW,
        quota: AGY_CLAUDE_LOW,
      }),
    ).toEqual({ ok: true, model: "custom-model" });
  });

  it("refuses without switching on non-Antigravity providers or when secondModel is unset", () => {
    const claudeResult = chooseModel({
      provider: "claude-code",
      model: "opus",
      secondModel: "gemini-4-neon-high",
      minQuotaPercent: 10,
      now: NOW,
      quota: reading("claude-code", [limit({ remaining: 0.03 })]),
    });
    expect(claudeResult.ok).toBe(false);

    const noSecond = chooseModel({
      provider: "antigravity",
      model: "claude-sonnet-5-5-medium",
      minQuotaPercent: 10,
      now: NOW,
      quota: AGY_CLAUDE_LOW,
    });
    expect(noSecond.ok).toBe(false);
    if (!noSecond.ok) {
      expect(noSecond.low.resetsAt).toBe(FUTURE_LATE);
    }
  });
});

describe("chooseModel: switching in both directions", () => {
  it("switches from Claude/GPT to Gemini and from Gemini to Claude/GPT", () => {
    const toGemini = chooseModel({
      provider: "antigravity",
      model: "claude-opus-5-5-medium",
      secondModel: "gemini-4-neon-high",
      minQuotaPercent: 10,
      now: NOW,
      quota: AGY_CLAUDE_LOW,
    });
    expect(toGemini).toEqual({
      ok: true,
      model: "gemini-4-neon-high",
      switchedFrom: {
        model: "claude-opus-5-5-medium",
        reason: `antigravity's Claude and GPT models: Weekly Limit Remaining is at 3% (minimum 10%), resets ${formatLocalDateTime(FUTURE_LATE)}`,
      },
    });

    const toClaude = chooseModel({
      provider: "antigravity",
      model: "gemini-4-neon-high",
      secondModel: "claude-sonnet-5-5-medium",
      minQuotaPercent: 10,
      now: NOW,
      quota: AGY_GEMINI_LOW,
    });
    expect(toClaude).toEqual({
      ok: true,
      model: "claude-sonnet-5-5-medium",
      switchedFrom: {
        model: "gemini-4-neon-high",
        reason: `antigravity's Gemini Models: Five Hour Limit Remaining is at 4% (minimum 10%), resets ${formatLocalDateTime(FUTURE_EARLY)}`,
      },
    });
  });
});

describe("chooseModel: switching with unknown second quota or hit limits", () => {
  it("switches when the second model's quota is unknown or at exact minimum, or usual hit a limit", () => {
    const secondUnknown = reading("antigravity", [
      limit({
        label: "Claude and GPT models: Five Hour Limit Remaining",
        group: "Claude and GPT models",
        remaining: 0.02,
        resetsAt: FUTURE_EARLY,
      }),
      limit({
        label: "Gemini Models: Five Hour Limit Remaining",
        group: "Gemini Models",
        remaining: null,
        resetsAt: FUTURE_EARLY,
      }),
    ]);
    expect(
      chooseModel({
        provider: "antigravity",
        model: "claude-sonnet-5-5-medium",
        secondModel: "gemini-4-neon-high",
        minQuotaPercent: 10,
        now: NOW,
        quota: secondUnknown,
      }),
    ).toMatchObject({ ok: true, model: "gemini-4-neon-high" });

    const fromHit = chooseModel({
      provider: "antigravity",
      model: "claude-sonnet-5-5-medium",
      secondModel: "gemini-4-neon-high",
      minQuotaPercent: 10,
      now: NOW,
      quota: reading("antigravity", [
        limit({
          label: "Gemini Models: Five Hour Limit Remaining",
          group: "Gemini Models",
          remaining: 0.1,
          resetsAt: FUTURE_EARLY,
        }),
      ]),
      hitLimits: [
        hit({
          provider: "antigravity",
          model: "claude-sonnet-5-5-medium",
          limit: "5-hour third-party",
          resetsAt: FUTURE_EARLY,
        }),
      ],
    });
    expect(fromHit).toEqual({
      ok: true,
      model: "gemini-4-neon-high",
      switchedFrom: {
        model: "claude-sonnet-5-5-medium",
        reason: `antigravity's 5-hour third-party is at 0% (minimum 10%), resets ${formatLocalDateTime(FUTURE_EARLY)}`,
      },
    });
  });
});

describe("chooseModel: both models low with known resets", () => {
  it("gives both reasons and the earlier known reset when both resets are known", () => {
    const bothLow = reading("antigravity", [
      limit({
        label: "Claude and GPT models: Weekly Limit Remaining",
        group: "Claude and GPT models",
        remaining: 0.03,
        resetsAt: FUTURE_LATE,
      }),
      limit({
        label: "Gemini Models: Five Hour Limit Remaining",
        group: "Gemini Models",
        remaining: 0.05,
        resetsAt: FUTURE_EARLY,
      }),
    ]);
    const result = chooseModel({
      provider: "antigravity",
      model: "claude-opus-5-5-medium",
      secondModel: "gemini-4-neon-high",
      minQuotaPercent: 10,
      now: NOW,
      quota: bothLow,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.low.resetsAt).toBe(FUTURE_EARLY);
      expect(result.low.reason).toContain("Claude and GPT models: Weekly Limit Remaining is at 3%");
      expect(result.low.reason).toContain("Gemini Models: Five Hour Limit Remaining is at 5%");
      expect(result.low.reason).toContain(`first reset ${formatLocalDateTime(FUTURE_EARLY)}`);
    }
  });
});

describe("chooseModel: both models low with unknown resets", () => {
  it("uses the sole known reset when one reset is unknown, and null when neither is known", () => {
    const oneKnown = chooseModel({
      provider: "antigravity",
      model: "claude-sonnet-5-5-medium",
      secondModel: "gemini-4-neon-high",
      minQuotaPercent: 10,
      now: NOW,
      quota: reading("antigravity", [
        limit({
          label: "Claude and GPT models: Five Hour Limit Remaining",
          group: "Claude and GPT models",
          remaining: 0.03,
          resetsAt: null,
        }),
      ]),
      hitLimits: [
        hit({
          provider: "antigravity",
          model: "gemini-4-neon-high",
          limit: "5-hour gemini",
          resetsAt: FUTURE_EARLY,
        }),
      ],
    });
    expect(oneKnown.ok).toBe(false);
    if (!oneKnown.ok) {
      expect(oneKnown.low.resetsAt).toBe(FUTURE_EARLY);
      expect(oneKnown.low.reason).toContain("reset time unknown");
      expect(oneKnown.low.reason).toContain("5-hour gemini is at 0%");
      expect(oneKnown.low.reason).toContain(`first reset ${formatLocalDateTime(FUTURE_EARLY)}`);
    }

    const neitherKnown = chooseModel({
      provider: "antigravity",
      model: "claude-sonnet-5-5-medium",
      secondModel: "gemini-4-neon-high",
      minQuotaPercent: 10,
      now: NOW,
      quota: reading("antigravity", [
        limit({
          label: "Claude and GPT models: Five Hour Limit Remaining",
          group: "Claude and GPT models",
          remaining: 0.02,
          resetsAt: null,
        }),
        limit({
          label: "Gemini Models: Five Hour Limit Remaining",
          group: "Gemini Models",
          remaining: 0.04,
          resetsAt: null,
        }),
      ]),
    });
    expect(neitherKnown.ok).toBe(false);
    if (!neitherKnown.ok) {
      expect(neitherKnown.low.resetsAt).toBeNull();
      expect(neitherKnown.low.reason).toContain("Claude and GPT models");
      expect(neitherKnown.low.reason).toContain("Gemini Models");
      expect(neitherKnown.low.reason).not.toContain("first reset");
    }
  });
});

describe("formatModelSwitchLine", () => {
  it("formats the terminal switch line without doubling a trailing full stop", () => {
    const reason = "antigravity's Weekly Limit is at 3% (minimum 10%), resets 2027-01-01 19:21";
    expect(
      formatModelSwitchLine("planner", "gemini-4-neon-high", {
        model: "claude-opus-5-5-medium",
        reason,
      }),
    ).toBe(`The planner runs on gemini-4-neon-high instead of claude-opus-5-5-medium: ${reason}.`);
    expect(
      formatModelSwitchLine("reviewer", "claude-sonnet-5-5-medium", {
        model: "gemini-4-neon-high",
        reason: `${reason}.`,
      }),
    ).toBe(
      `The reviewer runs on claude-sonnet-5-5-medium instead of gemini-4-neon-high: ${reason}.`,
    );
  });
});

describe("checkRestartQuota: normal quota checks", () => {
  it("checks the other model in either direction and refuses unknown usual groups or unset second models", () => {
    expect(
      checkRestartQuota({
        provider: "antigravity",
        usualModel: "claude-sonnet-5-5-medium",
        secondModel: "gemini-4-neon-high",
        currentModel: "claude-sonnet-5-5-medium",
        minQuotaPercent: 10,
        now: NOW,
        quota: AGY_CLAUDE_LOW,
      }),
    ).toEqual({ ok: true, model: "gemini-4-neon-high" });

    expect(
      checkRestartQuota({
        provider: "antigravity",
        usualModel: "claude-sonnet-5-5-medium",
        secondModel: "gemini-4-neon-high",
        currentModel: "gemini-4-neon-high",
        minQuotaPercent: 10,
        now: NOW,
        quota: AGY_GEMINI_LOW,
      }),
    ).toEqual({ ok: true, model: "claude-sonnet-5-5-medium" });

    expect(
      checkRestartQuota({
        provider: "antigravity",
        usualModel: "custom-model",
        secondModel: "gemini-4-neon-high",
        currentModel: "custom-model",
        minQuotaPercent: 10,
        now: NOW,
        quota: AGY_CLAUDE_LOW,
      }),
    ).toEqual({ ok: false });

    expect(
      checkRestartQuota({
        provider: "antigravity",
        usualModel: "claude-sonnet-5-5-medium",
        currentModel: "claude-sonnet-5-5-medium",
        minQuotaPercent: 10,
        now: NOW,
        quota: AGY_CLAUDE_LOW,
      }),
    ).toEqual({ ok: false });
  });
});

describe("checkRestartQuota: ignore-quota and minQuotaPercent 0", () => {
  it("skips live quota and refuses only on an active hit for the other group", () => {
    const currentHit = hit({
      provider: "antigravity",
      model: "claude-sonnet-5-5-medium",
      limit: "5-hour third-party",
      resetsAt: FUTURE_EARLY,
    });
    const otherHit = hit({
      provider: "antigravity",
      model: "gemini-4-neon-high",
      limit: "5-hour gemini",
      resetsAt: FUTURE_EARLY,
    });

    for (const override of [
      { ignoreQuota: true, minQuotaPercent: 10 },
      { ignoreQuota: false, minQuotaPercent: 0 },
    ]) {
      expect(
        checkRestartQuota({
          provider: "antigravity",
          usualModel: "claude-sonnet-5-5-medium",
          secondModel: "gemini-4-neon-high",
          currentModel: "claude-sonnet-5-5-medium",
          ...override,
          now: NOW,
          quota: AGY_LOW_BOTH,
          hitLimits: [currentHit],
        }),
      ).toEqual({ ok: true, model: "gemini-4-neon-high" });

      const refused = checkRestartQuota({
        provider: "antigravity",
        usualModel: "claude-sonnet-5-5-medium",
        secondModel: "gemini-4-neon-high",
        currentModel: "claude-sonnet-5-5-medium",
        ...override,
        now: NOW,
        quota: AGY_LOW_BOTH,
        hitLimits: [currentHit, otherHit],
      });
      expect(refused.ok).toBe(false);
      if (!refused.ok) {
        expect(refused.low?.resetsAt).toBe(FUTURE_EARLY);
      }
    }
  });
});
