import {
  ProviderDriverKind,
  ProviderInstanceId,
  RunAttemptId,
  RunId,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type UsageLimitSourceSnapshot,
  UsageLimitSourceId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  deriveThreadTurnTelemetry,
  poolSources,
  resolveThreadDetailsLimits,
} from "./ThreadDetailsUsage.logic";

const now = Date.parse("2026-10-30T12:00:00.000Z");
const checkedAt = "2026-10-30T11:59:00.000Z";
const claude = ProviderDriverKind.make("claudeAgent");
const codex = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("claudeAgent");

function limitsAt(usedPercent: number): ServerProviderUsageLimits {
  return {
    checkedAt,
    windows: [
      {
        id: "five_hour",
        kind: "session",
        label: "Session",
        usedPercent,
        windowDurationMins: 300,
        resetsAt: "2026-10-30T13:17:00.000Z",
      },
    ],
  };
}

const unsupported: ServerProviderUsageLimits = {
  checkedAt,
  windows: [],
  unavailable: { reason: "unsupported" },
};

function claudeInstance(usageLimits: ServerProviderUsageLimits): ServerProvider {
  return {
    instanceId,
    driver: claude,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: {
      status: "authenticated",
      type: "customEndpoint",
      label: "Custom API endpoint",
      endpoint: "http://127.0.0.1:8317",
    },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits,
  };
}

interface HubAccountInput {
  readonly id: string;
  readonly driver?: ProviderDriverKind;
  readonly models?: readonly string[];
  readonly limits: ServerProviderUsageLimits;
}

function hub(
  label: string,
  accounts: readonly HubAccountInput[],
  origin = "http://127.0.0.1:8317",
): UsageLimitSourceSnapshot {
  return {
    id: UsageLimitSourceId.make(label),
    kind: "cliproxy",
    label,
    origin,
    checkedAt,
    accounts: accounts.map((account) => ({
      id: account.id,
      driver: account.driver ?? claude,
      ...(account.models ? { models: account.models } : {}),
      usageLimits: account.limits,
    })),
  };
}

function shown(
  own: ServerProviderUsageLimits,
  sources: readonly UsageLimitSourceSnapshot[],
  model: string | null,
) {
  const resolved = resolveThreadDetailsLimits(
    instanceId,
    model,
    [claudeInstance(own)],
    sources,
    now,
  );
  if (resolved?.kind !== "pool") return resolved;
  return {
    kind: resolved.kind,
    rows: resolved.windows.map((window) => ({
      label: window.label,
      left: window.remainingPercent,
      accounts: window.members.length,
      from: poolSources(window),
    })),
  };
}

describe("resolveThreadDetailsLimits", () => {
  it("pools only the accounts the hub routes the model to, even of another driver", () => {
    const sources = [
      hub("Hub", [
        { id: "a.json", models: ["claude-opus-5-5"], limits: limitsAt(10) },
        { id: "c.json", driver: codex, models: ["gpt-5.6-sol"], limits: limitsAt(30) },
      ]),
    ];
    expect(shown(unsupported, sources, "gpt-5.6-sol[1m]")).toEqual({
      kind: "pool",
      rows: [{ label: "Session", left: 70, accounts: 1, from: { hubs: ["Hub"], signedIn: false } }],
    });
  });
});

describe("deriveThreadTurnTelemetry", () => {
  const runId = RunId.make("run-1");
  const attemptId = RunAttemptId.make("attempt-1");
  const dt = (iso: string) => DateTime.makeUnsafe(iso);

  it("derives TTFT, active tok/s, and cache hit rate from turnTokenUsage", () => {
    const result = deriveThreadTurnTelemetry(
      {
        runs: [
          {
            id: runId,
            status: "completed",
            requestedAt: dt("2026-12-17T10:00:00.000Z"),
            startedAt: dt("2026-12-17T10:00:00.100Z"),
            workStartedAt: dt("2026-12-17T10:00:00.200Z"),
            completedAt: dt("2026-12-17T10:00:10.200Z"),
          },
        ],
        attempts: [{ id: attemptId, runId }],
        providerTurns: [
          {
            runAttemptId: attemptId,
            ordinal: 1,
            completedAt: dt("2026-12-17T10:00:10.200Z"),
            turnTokenUsage: {
              usageScope: "main_agent",
              usageStatus: "complete",
              hasSubagents: false,
              inputTokens: 1000,
              cachedInputTokens: 800,
              outputTokens: 300,
            },
          },
        ],
        nodes: [
          {
            runId,
            kind: "reasoning",
            startedAt: dt("2026-12-17T10:00:01.200Z"),
            completedAt: dt("2026-12-17T10:00:03.200Z"),
          },
          {
            runId,
            kind: "assistant_message",
            startedAt: dt("2026-12-17T10:00:04.200Z"),
            completedAt: dt("2026-12-17T10:00:08.200Z"),
          },
        ],
        messages: [
          {
            runId,
            role: "assistant",
            text: "Hello world",
            createdAt: dt("2026-12-17T10:00:04.200Z"),
          },
        ],
        visibleTurnItems: [],
      },
      null,
    );

    expect(result).toEqual({
      ttftMs: 1000,
      durationMs: 10_000,
      thinkingMs: 2000,
      textGenerationMs: 4000,
      outputTokens: 300,
      tokensPerSec: 50,
      outputChars: 11,
      charsPerSec: 2.75,
      inputTokens: 1000,
      cacheHitPercent: 80,
      isRunning: false,
    });
  });

  it("falls back to character throughput when outputTokens is unavailable", () => {
    const result = deriveThreadTurnTelemetry(
      {
        runs: [
          {
            id: runId,
            status: "completed",
            requestedAt: dt("2026-12-17T10:00:00.000Z"),
            startedAt: dt("2026-12-17T10:00:00.000Z"),
            completedAt: dt("2026-12-17T10:00:05.000Z"),
          },
        ],
        attempts: [],
        providerTurns: [],
        nodes: [
          {
            runId,
            kind: "assistant_message",
            startedAt: dt("2026-12-17T10:00:01.000Z"),
            completedAt: dt("2026-12-17T10:00:05.000Z"),
          },
        ],
        messages: [
          {
            runId,
            role: "assistant",
            text: "a".repeat(200),
            createdAt: dt("2026-12-17T10:00:01.000Z"),
          },
        ],
        visibleTurnItems: [],
      },
      null,
    );

    expect(result?.tokensPerSec).toBeNull();
    expect(result?.charsPerSec).toBe(50);
    expect(result?.ttftMs).toBe(1000);
    expect(result?.durationMs).toBe(5000);
  });

  it("keeps the last settled run metrics pinned while a new run is active", () => {
    const runningRunId = RunId.make("run-2");
    const result = deriveThreadTurnTelemetry(
      {
        runs: [
          {
            id: runId,
            status: "completed",
            requestedAt: dt("2026-12-17T10:00:00.000Z"),
            startedAt: dt("2026-12-17T10:00:00.000Z"),
            completedAt: dt("2026-12-17T10:00:05.000Z"),
          },
          {
            id: runningRunId,
            status: "running",
            requestedAt: dt("2026-12-17T10:01:00.000Z"),
            startedAt: dt("2026-12-17T10:01:00.000Z"),
            completedAt: null,
          },
        ],
        attempts: [{ id: attemptId, runId }],
        providerTurns: [
          {
            runAttemptId: attemptId,
            ordinal: 1,
            completedAt: dt("2026-12-17T10:00:05.000Z"),
            turnTokenUsage: {
              usageScope: "main_agent",
              usageStatus: "complete",
              hasSubagents: false,
              inputTokens: 500,
              outputTokens: 200,
            },
          },
        ],
        nodes: [
          {
            runId,
            kind: "assistant_message",
            startedAt: dt("2026-12-17T10:00:01.000Z"),
            completedAt: dt("2026-12-17T10:00:05.000Z"),
          },
          {
            runId: runningRunId,
            kind: "reasoning",
            startedAt: dt("2026-12-17T10:01:02.000Z"),
            completedAt: null,
          },
        ],
        messages: [],
        visibleTurnItems: [],
      },
      null,
    );

    expect(result).toMatchObject({
      ttftMs: 1000,
      durationMs: 5000,
      outputTokens: 200,
      tokensPerSec: 50,
      isRunning: false,
    });
  });
});
