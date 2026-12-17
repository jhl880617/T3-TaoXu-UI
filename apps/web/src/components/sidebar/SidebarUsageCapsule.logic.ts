import {
  type ServerProvider,
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
  type UsageProviderKind,
} from "@t3tools/contracts";
import {
  collectLimitAccounts,
  collectLimitPools,
  displayLimitWindows,
  type LimitPool,
  type LimitPoolWindow,
  type LimitPresentations,
  providersWithLimits,
  remainingPercent,
  usageLimitDisplayPercent,
} from "@t3tools/shared/usageLimits";

import { PROVIDER_ORDER, PROVIDER_PRESENTATION } from "../usage/usageProviders";

export const SIDEBAR_USAGE_STALE_MS = 60 * 60 * 1000;
export const SIDEBAR_USAGE_ORDER_STORAGE_KEY = "t3code:taoxu-ui:usage-provider-order:v1";

export interface SidebarUsageWindowItem {
  readonly id: string;
  readonly kind: ServerProviderUsageWindow["kind"];
  readonly label: string;
  readonly remainingPercent: number;
  readonly displayedPercent: number;
  readonly window: ServerProviderUsageWindow;
  readonly pool: LimitPool | null;
}

export type SidebarUsageEntryStatus = "ok" | "stale" | "unread";

export interface SidebarUsageProviderEntry {
  readonly kind: UsageProviderKind;
  readonly driver: ServerProvider["driver"];
  readonly label: string;
  readonly color: string;
  readonly status: SidebarUsageEntryStatus;
  readonly ringDisplayedPercent: number | null;
  readonly ringRemainingPercent: number;
  readonly windows: readonly SidebarUsageWindowItem[];
  readonly noticeKind: "needsAccess" | "probeFailed" | "noLimits" | null;
  readonly noticeMessage: string | null;
}

const DRIVER_TO_USAGE_KIND = new Map<ServerProvider["driver"], UsageProviderKind>(
  PROVIDER_ORDER.map((kind) => [PROVIDER_PRESENTATION[kind].driverKind, kind]),
);

function usageKindForDriver(driver: ServerProvider["driver"]): UsageProviderKind | null {
  return DRIVER_TO_USAGE_KIND.get(driver) ?? null;
}

function antigravityWindowBucket(
  window: Pick<ServerProviderUsageWindow, "id" | "label">,
): "gemini" | "thirdParty" | "other" {
  const label = window.label.trim().toLowerCase();
  const labelGroup = label.match(/^(.+?)(?: · .+| session| weekly)$/)?.[1]?.trim();
  const idPrefix = window.id.match(/^(.+)-[^-]+$/)?.[1]?.toLowerCase();
  if (
    idPrefix === "gemini" ||
    idPrefix?.startsWith("gemini-") ||
    label === "session" ||
    label === "weekly" ||
    label.startsWith("gemini ") ||
    labelGroup?.startsWith("gemini")
  ) {
    return "gemini";
  }
  if (
    idPrefix === "3p" ||
    idPrefix?.startsWith("3p-") ||
    label.startsWith("claude and gpt ") ||
    labelGroup?.includes("claude") ||
    labelGroup?.includes("gpt")
  ) {
    return "thirdParty";
  }
  return "other";
}

function pickHighestUsageWindow<T extends { readonly remainingPercent: number }>(
  windows: readonly T[],
): T | null {
  let picked: T | null = null;
  for (const window of windows) {
    if (picked === null || window.remainingPercent < picked.remainingPercent) {
      picked = window;
    }
  }
  return picked;
}

/**
 * Selects the window represented on the capsule ring:
 * - Antigravity prefers Gemini windows and falls back to Claude/GPT only when all Gemini windows
 *   are exhausted (0% left) or completely unused (100% left).
 * - Other providers pick the tightest window (lowest remaining / highest used).
 */
function selectRingWindow(
  kind: UsageProviderKind,
  windows: readonly SidebarUsageWindowItem[],
): SidebarUsageWindowItem | null {
  if (windows.length === 0) return null;
  if (kind !== "antigravity") {
    return pickHighestUsageWindow(windows);
  }
  const gemini = windows.filter((window) => antigravityWindowBucket(window) === "gemini");
  if (gemini.length === 0) {
    return pickHighestUsageWindow(windows);
  }
  const allFull = gemini.every((window) => window.remainingPercent <= 0);
  const allEmpty = gemini.every((window) => window.remainingPercent >= 100);
  if (allFull || allEmpty) {
    const thirdParty = windows.filter((window) => antigravityWindowBucket(window) === "thirdParty");
    if (thirdParty.length > 0) {
      return pickHighestUsageWindow(thirdParty);
    }
  }
  return pickHighestUsageWindow(gemini);
}

function toRepresentativeWindow(window: LimitPoolWindow): ServerProviderUsageWindow {
  const memberWindow = window.members[0]?.window;
  return {
    id: window.id,
    kind: window.kind,
    label: window.label,
    usedPercent: window.usedPercent,
    resetsAt:
      memberWindow?.resetsAt ??
      (window.resets[0] ? new Date(window.resets[0].at).toISOString() : undefined),
    windowDurationMins: memberWindow?.windowDurationMins,
  };
}

function latestCheckedAtMillis(pool: LimitPool): number | null {
  let latest: number | null = null;
  for (const account of pool.accounts) {
    const checkedAt = Date.parse(account.limits.checkedAt);
    if (Number.isFinite(checkedAt) && (latest === null || checkedAt > latest)) {
      latest = checkedAt;
    }
  }
  return latest;
}

function buildFallbackEntry(
  kind: UsageProviderKind,
  driver: ServerProvider["driver"],
  limits: ServerProviderUsageLimits | undefined,
  showUsed: boolean,
): SidebarUsageProviderEntry {
  const presentation = PROVIDER_PRESENTATION[kind];
  if (limits && limits.windows.length > 0) {
    const windows: SidebarUsageWindowItem[] = limits.windows.map((window) => {
      const remaining = remainingPercent(window);
      return {
        id: window.id,
        kind: window.kind,
        label: window.label,
        remainingPercent: remaining,
        displayedPercent: usageLimitDisplayPercent(remaining, showUsed),
        window,
        pool: null,
      };
    });
    const ringWindow = selectRingWindow(kind, windows);
    return {
      kind,
      driver,
      label: presentation.label,
      color: presentation.color,
      status: "stale",
      ringDisplayedPercent: ringWindow ? ringWindow.displayedPercent : null,
      ringRemainingPercent: ringWindow ? ringWindow.remainingPercent : 100,
      windows,
      noticeKind: limits.unavailable?.reason === "probeFailed" ? "probeFailed" : null,
      noticeMessage: limits.unavailable?.message ?? null,
    };
  }

  return {
    kind,
    driver,
    label: presentation.label,
    color: presentation.color,
    status: "unread",
    ringDisplayedPercent: null,
    ringRemainingPercent: 100,
    windows: [],
    noticeKind: limits?.needsUsageAccess
      ? "needsAccess"
      : limits?.unavailable?.reason === "probeFailed"
        ? "probeFailed"
        : "noLimits",
    noticeMessage: limits?.unavailable?.message ?? null,
  };
}

function orderIndexMap(
  order: readonly UsageProviderKind[],
): ReadonlyMap<UsageProviderKind, number> {
  const seen = new Map<UsageProviderKind, number>();
  for (const kind of order) {
    if (!seen.has(kind)) {
      seen.set(kind, seen.size);
    }
  }
  for (const kind of PROVIDER_ORDER) {
    if (!seen.has(kind)) {
      seen.set(kind, seen.size);
    }
  }
  return seen;
}

/**
 * Reorders `currentOrder` by swapping `kind` with its adjacent item in `visibleKinds`
 * (`-1` moves earlier, `1` moves later), keeping non-visible items in place.
 */
export function moveUsageProviderOrder(
  currentOrder: readonly UsageProviderKind[],
  visibleKinds: readonly UsageProviderKind[],
  kind: UsageProviderKind,
  direction: -1 | 1,
): readonly UsageProviderKind[] {
  const visibleIndex = visibleKinds.indexOf(kind);
  const targetIndex = visibleIndex + direction;
  if (visibleIndex < 0 || targetIndex < 0 || targetIndex >= visibleKinds.length) {
    return currentOrder;
  }
  const neighborKind = visibleKinds[targetIndex];
  if (!neighborKind) return currentOrder;

  const baseOrder = [...orderIndexMap(currentOrder).keys()];
  const fromPos = baseOrder.indexOf(kind);
  const toPos = baseOrder.indexOf(neighborKind);
  if (fromPos < 0 || toPos < 0) return currentOrder;

  const next = [...baseOrder];
  next[fromPos] = neighborKind;
  next[toPos] = kind;
  return next;
}

export function collectSidebarUsageEntries(
  presentations: LimitPresentations,
  now: number,
  showUsed: boolean,
  customOrder: readonly UsageProviderKind[] = PROVIDER_ORDER,
): readonly SidebarUsageProviderEntry[] {
  const accounts = collectLimitAccounts(presentations);
  const pools = collectLimitPools(accounts, now);
  const byKind = new Map<UsageProviderKind, SidebarUsageProviderEntry>();

  for (const pool of pools) {
    const kind = usageKindForDriver(pool.driver);
    if (!kind) continue;
    const presentation = PROVIDER_PRESENTATION[kind];
    const poolWindows = displayLimitWindows(pool);
    if (poolWindows.length === 0) continue;

    const windows: SidebarUsageWindowItem[] = poolWindows.map((poolWindow) => {
      const repWindow = toRepresentativeWindow(poolWindow);
      const remaining = remainingPercent(repWindow);
      return {
        id: poolWindow.id,
        kind: poolWindow.kind,
        label: poolWindow.label,
        remainingPercent: remaining,
        displayedPercent: usageLimitDisplayPercent(remaining, showUsed),
        window: repWindow,
        pool,
      };
    });

    const ringWindow = selectRingWindow(kind, windows);
    const checkedAt = latestCheckedAtMillis(pool);
    const isStale = checkedAt !== null && now - checkedAt > SIDEBAR_USAGE_STALE_MS;

    byKind.set(kind, {
      kind,
      driver: pool.driver,
      label: presentation.label,
      color: presentation.color,
      status: isStale ? "stale" : "ok",
      ringDisplayedPercent: ringWindow ? ringWindow.displayedPercent : null,
      ringRemainingPercent: ringWindow ? ringWindow.remainingPercent : 100,
      windows,
      noticeKind: null,
      noticeMessage: null,
    });
  }

  for (const envPresentation of presentations.values()) {
    const config = envPresentation.serverConfig;
    if (!config) continue;

    for (const provider of providersWithLimits(config.providers)) {
      const kind = usageKindForDriver(provider.driver);
      if (!kind || byKind.has(kind)) continue;

      const limits = provider.usageLimits;
      if (!limits || limits.unavailable?.reason === "unsupported") continue;

      byKind.set(kind, buildFallbackEntry(kind, provider.driver, limits, showUsed));
    }

    for (const source of config.usageLimitSources ?? []) {
      for (const account of source.accounts) {
        const kind = usageKindForDriver(account.driver);
        if (!kind || byKind.has(kind)) continue;
        if (account.usageLimits.unavailable?.reason === "unsupported") continue;
        byKind.set(kind, buildFallbackEntry(kind, account.driver, account.usageLimits, showUsed));
      }
    }
  }

  const orderIndex = orderIndexMap(customOrder);
  return [...byKind.values()].toSorted(
    (left, right) =>
      (orderIndex.get(left.kind) ?? Number.MAX_SAFE_INTEGER) -
      (orderIndex.get(right.kind) ?? Number.MAX_SAFE_INTEGER),
  );
}
