import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import type { LimitPresentations } from "@t3tools/shared/usageLimits";
import { describe, expect, it } from "vite-plus/test";

import {
  collectSidebarUsageEntries,
  moveUsageProviderOrder,
  SIDEBAR_USAGE_STALE_MS,
} from "./SidebarUsageCapsule.logic";

const ENV_ID = EnvironmentId.make("env-1");
const NOW = Date.parse("2026-12-17T12:00:00.000Z");

function makeProvider(
  driver: string,
  usageLimits?: ServerProviderUsageLimits,
  overrides: Partial<ServerProvider> = {},
): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(`${driver}-default`),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: new Date(NOW).toISOString(),
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits,
    ...overrides,
  };
}

function makePresentations(providers: readonly ServerProvider[]): LimitPresentations {
  return new Map([
    [
      ENV_ID,
      {
        entry: { target: { label: "Local" } },
        serverConfig: { providers, usageLimitSources: [] },
      },
    ],
  ]);
}

function win(
  id: string,
  kind: ServerProviderUsageWindow["kind"],
  label: string,
  usedPercent: number,
): ServerProviderUsageWindow {
  return { id, kind, label, usedPercent };
}

describe("collectSidebarUsageEntries", () => {
  it("picks highest-used Gemini window for Antigravity unless Gemini is all full or all empty", () => {
    const checkedAt = new Date(NOW - 60_000).toISOString();
    const normal = makeProvider("antigravity", {
      checkedAt,
      windows: [
        win("gemini-session", "session", "Session", 32),
        win("gemini-weekly", "weekly", "Weekly", 59),
        win("3p-session", "session", "Claude and GPT session", 90),
      ],
    });
    const [normalEntry] = collectSidebarUsageEntries(makePresentations([normal]), NOW, false);
    expect(normalEntry?.ringDisplayedPercent).toBe(41);

    const allFull = makeProvider("antigravity", {
      checkedAt,
      windows: [
        win("gemini-session", "session", "Session", 100),
        win("gemini-weekly", "weekly", "Weekly", 100),
        win("3p-session", "session", "Claude and GPT session", 55),
      ],
    });
    const [fullEntry] = collectSidebarUsageEntries(makePresentations([allFull]), NOW, false);
    expect(fullEntry?.ringDisplayedPercent).toBe(45);

    const allEmpty = makeProvider("antigravity", {
      checkedAt,
      windows: [
        win("gemini-session", "session", "Session", 0),
        win("gemini-weekly", "weekly", "Weekly", 0),
        win("3p-weekly", "weekly", "Claude and GPT weekly", 51),
      ],
    });
    const [emptyEntry] = collectSidebarUsageEntries(makePresentations([allEmpty]), NOW, false);
    expect(emptyEntry?.ringDisplayedPercent).toBe(49);
  });

  it("follows default T3 provider order, respects customOrder and showUsed", () => {
    const checkedAt = new Date(NOW - 60_000).toISOString();
    const codex = makeProvider("codex", {
      checkedAt,
      windows: [win("primary", "session", "Session", 0), win("secondary", "weekly", "Weekly", 19)],
    });
    const claude = makeProvider("claudeAgent", {
      checkedAt,
      windows: [win("seven_day", "weekly", "Weekly", 65)],
    });
    const ag = makeProvider("antigravity", {
      checkedAt,
      windows: [win("gemini-weekly", "weekly", "Weekly", 59)],
    });

    const entriesLeft = collectSidebarUsageEntries(
      makePresentations([ag, claude, codex]),
      NOW,
      false,
    );
    expect(entriesLeft.map((e) => [e.kind, e.ringDisplayedPercent])).toEqual([
      ["codex", 81],
      ["claude", 35],
      ["antigravity", 41],
    ]);

    const entriesUsed = collectSidebarUsageEntries(
      makePresentations([ag, claude, codex]),
      NOW,
      true,
      ["antigravity", "codex"],
    );
    expect(entriesUsed.map((e) => [e.kind, e.ringDisplayedPercent])).toEqual([
      ["antigravity", 59],
      ["codex", 19],
      ["claude", 65],
    ]);

    const moved = moveUsageProviderOrder(
      ["codex", "claude", "antigravity"],
      ["codex", "antigravity"],
      "antigravity",
      -1,
    );
    expect(moved.indexOf("antigravity")).toBeLessThan(moved.indexOf("codex"));
  });

  it("marks stale and unread entries without collecting providers lacking usageLimits", () => {
    const stale = makeProvider("codex", {
      checkedAt: new Date(NOW - SIDEBAR_USAGE_STALE_MS - 1_000).toISOString(),
      windows: [win("secondary", "weekly", "Weekly", 10)],
    });
    const unread = makeProvider("claudeAgent", {
      checkedAt: new Date(NOW).toISOString(),
      windows: [],
      unavailable: { reason: "probeFailed", message: "Probe timed out" },
    });
    const fresh = makeProvider("antigravity", {
      checkedAt: new Date(NOW - 10_000).toISOString(),
      windows: [win("gemini-session", "session", "Session", 20)],
    });
    const noLimitsSupport = makeProvider("pi", undefined);

    const entries = collectSidebarUsageEntries(
      makePresentations([unread, stale, fresh, noLimitsSupport]),
      NOW,
      false,
    );
    expect(entries.map((e) => [e.kind, e.status, e.ringDisplayedPercent])).toEqual([
      ["codex", "stale", 90],
      ["claude", "unread", null],
      ["antigravity", "ok", 80],
    ]);
  });
});
