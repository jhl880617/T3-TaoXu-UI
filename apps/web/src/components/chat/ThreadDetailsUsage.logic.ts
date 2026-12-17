import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import {
  EnvironmentId,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import {
  collectLimitAccounts,
  collectLimitPools,
  collectProviderUsageLimits,
  displayLimitWindows,
  hubRoutes,
  instanceHubs,
  sortUsageWindows,
  type LimitPoolWindow,
} from "@t3tools/shared/usageLimits";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import * as DateTime from "effect/DateTime";

export type ThreadDetailsLimits =
  | { readonly kind: "instance"; readonly limits: ServerProviderUsageLimits }
  | { readonly kind: "pool"; readonly windows: readonly LimitPoolWindow[] };

// collectLimitAccounts keys its input by environment; the card reads one, so any id serves.
const CARD_ENVIRONMENT = EnvironmentId.make("thread-details");

export function resolveThreadDetailsLimits(
  providerInstanceId: ProviderInstanceId | null,
  model: string | null,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now: number,
): ThreadDetailsLimits | null {
  const provider = providers.find((entry) => entry.instanceId === providerInstanceId);
  if (!provider) return null;
  const report = collectProviderUsageLimits(provider.instanceId, providers, sources, now, model);
  // Only this instance's data: the report keeps one instance per login, and any other entry may be
  // a different login or workspace, so fall back to the instance's own snapshot.
  const fallbackOwn = provider.usageLimits;
  const fallbackWindows = fallbackOwn
    ? sortUsageWindows(provider.driver, fallbackOwn.windows)
    : undefined;
  const own =
    report?.accounts.find((entry) => entry.instanceId === provider.instanceId)?.limits ??
    (fallbackOwn && fallbackWindows !== fallbackOwn.windows
      ? { ...fallbackOwn, windows: fallbackWindows! }
      : fallbackOwn);
  if (!own) return null;
  const hubs = instanceHubs(provider, sources);
  if (limitsNotice(own) === null || hubs.length === 0) return { kind: "instance", limits: own };
  // An instance sent to a hub reads no limits of its own; its hub pools the accounts it spends.
  return hubPool(provider.driver, model, providers, hubs, now) ?? { kind: "instance", limits: own };
}

export function resolveThreadHttpQuotas(
  providerInstanceId: ProviderInstanceId | null,
  sources: UsageLimitSourceSnapshots,
) {
  if (providerInstanceId === null) return [];
  return sources.flatMap((source) =>
    source.kind === "http"
      ? (source.quotaAccounts ?? []).flatMap((account) =>
          account.providerInstanceId === providerInstanceId
            ? account.windows.map((window) => ({
                key: JSON.stringify([source.id, account.id, window.id]),
                accountLabel: account.label,
                window,
              }))
            : [],
        )
      : [],
  );
}

export function nextPoolReset(window: LimitPoolWindow, now: number) {
  const pooled = window.members.length > 1;
  return (
    window.resets.find((reset) => reset.at > now && (!pooled || reset.restoresPercent > 0)) ?? null
  );
}

function hubPool(
  driver: ServerProvider["driver"],
  model: string | null,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now: number,
): ThreadDetailsLimits | null {
  const routes = hubRoutes(sources, driver, model);
  const routed = sources.map((source) => ({
    ...source,
    accounts: source.accounts.filter(routes),
  }));
  const readable = routed
    .flatMap((source) => source.accounts)
    .filter((account) => limitsNotice(account.usageLimits) === null);
  if (readable.length === 0) return null;
  // A signed-in login joins the pool only as a fresher reading of an account the hub routes to.
  const signedIn = providers.filter((provider) =>
    readable.some(
      (account) =>
        account.driver === provider.driver &&
        account.workspaceId === provider.auth.workspaceId &&
        account.email !== undefined &&
        account.email.toLowerCase() === provider.auth.email?.toLowerCase(),
    ),
  );
  const presentations = new Map([
    [
      CARD_ENVIRONMENT,
      {
        entry: { target: { label: "" } },
        serverConfig: { providers: signedIn, usageLimitSources: routed },
      },
    ],
  ]);
  const pools = collectLimitPools(collectLimitAccounts(presentations), now);
  return pools.length > 0 ? { kind: "pool", windows: pools.flatMap(displayLimitWindows) } : null;
}

export function poolSources(window: Pick<LimitPoolWindow, "members">) {
  const hubs = window.members.flatMap(({ account }) =>
    account.environments.length === 0 && account.sourceLabel ? [account.sourceLabel] : [],
  );
  const signedIn = window.members.some(({ account }) => account.environments.length > 0);
  return { hubs: [...new Set(hubs)], signedIn };
}

export interface ThreadTurnTelemetry {
  readonly ttftMs: number | null;
  readonly durationMs: number | null;
  readonly thinkingMs: number | null;
  readonly textGenerationMs: number | null;
  readonly outputTokens: number | null;
  readonly tokensPerSec: number | null;
  readonly outputChars: number;
  readonly charsPerSec: number | null;
  readonly inputTokens: number | null;
  readonly cacheHitPercent: number | null;
  readonly isRunning: boolean;
}

const FIRST_RESPONSE_NODE_KINDS = new Set<string>(["reasoning", "assistant_message", "tool_call"]);
const RUNNING_RUN_STATUSES = new Set<string>(["running", "starting", "preparing", "waiting"]);

function toEpochMs(value: DateTime.DateTime | string | null | undefined): number | null {
  if (value == null) return null;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return DateTime.toEpochMillis(value);
}

function sumPositiveSpansMs(
  items: ReadonlyArray<{
    readonly startedAt: DateTime.DateTime | string | null | undefined;
    readonly completedAt: DateTime.DateTime | string | null | undefined;
  }>,
): number | null {
  let total = 0;
  let counted = false;
  for (const item of items) {
    const startMs = toEpochMs(item.startedAt);
    const endMs = toEpochMs(item.completedAt);
    if (startMs !== null && endMs !== null && endMs >= startMs) {
      total += endMs - startMs;
      counted = true;
    }
  }
  return counted && total > 0 ? total : null;
}

export type ThreadTurnTelemetryInput = {
  readonly runs: ReadonlyArray<
    Pick<
      ThreadStructure["runs"][number],
      "id" | "status" | "requestedAt" | "startedAt" | "workStartedAt" | "completedAt"
    >
  >;
  readonly attempts: ReadonlyArray<Pick<ThreadStructure["attempts"][number], "id" | "runId">>;
  readonly providerTurns: ReadonlyArray<
    Pick<
      ThreadStructure["providerTurns"][number],
      "runAttemptId" | "ordinal" | "promptDropped" | "completedAt" | "turnTokenUsage"
    >
  >;
  readonly nodes: ReadonlyArray<
    Pick<ThreadStructure["nodes"][number], "runId" | "kind" | "startedAt" | "completedAt">
  >;
  readonly messages: ReadonlyArray<
    Pick<ThreadStructure["messages"][number], "runId" | "role" | "text" | "createdAt">
  >;
  readonly visibleTurnItems: ReadonlyArray<{
    readonly item: Pick<
      ThreadStructure["visibleTurnItems"][number]["item"],
      "runId" | "type" | "startedAt" | "completedAt"
    >;
  }>;
};

function computeRunTelemetry(
  run: ThreadTurnTelemetryInput["runs"][number],
  projection: ThreadTurnTelemetryInput,
  contextWindow: Pick<
    ContextWindowSnapshot,
    "durationMs" | "lastInputTokens" | "lastCachedInputTokens" | "lastOutputTokens"
  > | null,
): ThreadTurnTelemetry | null {
  const attemptIds = new Set(
    projection.attempts.filter((attempt) => attempt.runId === run.id).map((attempt) => attempt.id),
  );
  const matchingTurns = projection.providerTurns.filter(
    (turn) => turn.runAttemptId !== null && attemptIds.has(turn.runAttemptId),
  );
  const latestTurn =
    matchingTurns
      .filter((turn) => turn.promptDropped !== true)
      .toSorted((left, right) => right.ordinal - left.ordinal)[0] ??
    matchingTurns.toSorted((left, right) => right.ordinal - left.ordinal)[0] ??
    null;

  const startCandidates = [
    toEpochMs(run.workStartedAt),
    toEpochMs(run.startedAt),
    toEpochMs(run.requestedAt),
  ].filter((ms): ms is number => ms !== null);
  const runStartMs = startCandidates[0] ?? null;
  const runCompletedMs = toEpochMs(run.completedAt) ?? toEpochMs(latestTurn?.completedAt);
  const isRunning = runCompletedMs === null && RUNNING_RUN_STATUSES.has(run.status);
  if (isRunning) return null;

  const runNodes = projection.nodes.filter((node) => node.runId === run.id);
  const runItems = projection.visibleTurnItems
    .map(({ item }) => item)
    .filter((item) => item.runId === run.id);

  const firstOutputTimestamps: number[] = [];
  for (const node of runNodes) {
    if (!FIRST_RESPONSE_NODE_KINDS.has(node.kind)) continue;
    const ms = toEpochMs(node.startedAt);
    if (ms !== null) firstOutputTimestamps.push(ms);
  }
  for (const item of runItems) {
    if (!FIRST_RESPONSE_NODE_KINDS.has(item.type)) continue;
    const ms = toEpochMs(item.startedAt);
    if (ms !== null) firstOutputTimestamps.push(ms);
  }
  for (const message of projection.messages) {
    if (message.runId !== run.id || message.role !== "assistant") continue;
    const ms = toEpochMs(message.createdAt);
    if (ms !== null) firstOutputTimestamps.push(ms);
  }
  const earliestOutputMs =
    firstOutputTimestamps.length > 0 ? Math.min(...firstOutputTimestamps) : null;
  const ttftAnchorMs =
    earliestOutputMs !== null
      ? (startCandidates.find((ms) => ms <= earliestOutputMs) ?? runStartMs)
      : runStartMs;
  const ttftMs =
    ttftAnchorMs !== null && earliestOutputMs !== null
      ? Math.max(0, earliestOutputMs - ttftAnchorMs)
      : null;

  let thinkingMs = sumPositiveSpansMs(runNodes.filter((node) => node.kind === "reasoning"));
  let textGenerationMs = sumPositiveSpansMs(
    runNodes.filter((node) => node.kind === "assistant_message"),
  );
  if (thinkingMs === null && textGenerationMs === null) {
    thinkingMs = sumPositiveSpansMs(runItems.filter((item) => item.type === "reasoning"));
    textGenerationMs = sumPositiveSpansMs(
      runItems.filter((item) => item.type === "assistant_message"),
    );
  }

  const durationMs =
    runStartMs !== null && runCompletedMs !== null && runCompletedMs >= runStartMs
      ? runCompletedMs - runStartMs
      : (contextWindow?.durationMs ?? null);

  const turnUsage =
    latestTurn?.turnTokenUsage && latestTurn.turnTokenUsage.usageStatus !== "unavailable"
      ? latestTurn.turnTokenUsage
      : null;
  const outputTokens = turnUsage?.outputTokens ?? contextWindow?.lastOutputTokens ?? null;
  const inputTokens = turnUsage?.inputTokens ?? contextWindow?.lastInputTokens ?? null;
  const cachedInputTokens =
    turnUsage?.cachedInputTokens ?? contextWindow?.lastCachedInputTokens ?? null;
  const cacheHitPercent =
    inputTokens !== null && inputTokens > 0 && cachedInputTokens !== null
      ? Math.min(100, Math.max(0, Math.round((cachedInputTokens / inputTokens) * 100)))
      : null;

  const activeOutputMs = (thinkingMs ?? 0) + (textGenerationMs ?? 0);
  const generationMs =
    activeOutputMs >= 50
      ? activeOutputMs
      : durationMs !== null
        ? Math.max(0, durationMs - (ttftMs ?? 0))
        : null;

  const tokensPerSec =
    outputTokens !== null && outputTokens > 0 && generationMs !== null && generationMs >= 50
      ? outputTokens / (generationMs / 1000)
      : null;

  let outputChars = 0;
  for (const message of projection.messages) {
    if (message.runId === run.id && message.role === "assistant") {
      outputChars += message.text.trim().length;
    }
  }
  const charDenominatorMs =
    textGenerationMs !== null && textGenerationMs >= 50 ? textGenerationMs : generationMs;
  const charsPerSec =
    outputChars > 0 && charDenominatorMs !== null && charDenominatorMs >= 50
      ? outputChars / (charDenominatorMs / 1000)
      : null;

  if (ttftMs === null && durationMs === null && tokensPerSec === null && charsPerSec === null) {
    return null;
  }

  return {
    ttftMs,
    durationMs,
    thinkingMs,
    textGenerationMs,
    outputTokens,
    tokensPerSec,
    outputChars,
    charsPerSec,
    inputTokens,
    cacheHitPercent,
    isRunning: false,
  };
}

/**
 * Derives latest settled-turn latency, throughput, and token breakdown from the quiet thread
 * projection. Keeps the previous settled run pinned while a new turn is running so metrics never
 * flash away or drop to empty dashes mid-turn.
 */
export function deriveThreadTurnTelemetry(
  projection: ThreadTurnTelemetryInput | null | undefined,
  contextWindow: Pick<
    ContextWindowSnapshot,
    "durationMs" | "lastInputTokens" | "lastCachedInputTokens" | "lastOutputTokens"
  > | null,
): ThreadTurnTelemetry | null {
  if (!projection) return null;

  let latestSettledIndex = -1;
  for (let index = projection.runs.length - 1; index >= 0; index -= 1) {
    const candidate = projection.runs[index]!;
    if (candidate.status === "rolled_back" || candidate.status === "queued") continue;
    if (toEpochMs(candidate.completedAt) !== null || !RUNNING_RUN_STATUSES.has(candidate.status)) {
      latestSettledIndex = index;
      break;
    }
  }
  if (latestSettledIndex === -1) return null;

  let partialFallback: ThreadTurnTelemetry | null = null;
  for (let index = latestSettledIndex; index >= 0; index -= 1) {
    const candidate = projection.runs[index]!;
    if (candidate.status === "rolled_back" || candidate.status === "queued") continue;
    const telemetry = computeRunTelemetry(
      candidate,
      projection,
      index === latestSettledIndex ? contextWindow : null,
    );
    if (telemetry === null) continue;
    const hasSpeed = telemetry.tokensPerSec !== null || telemetry.charsPerSec !== null;
    if (telemetry.ttftMs !== null && telemetry.durationMs !== null && hasSpeed) {
      return telemetry;
    }
    if (partialFallback === null) {
      partialFallback = telemetry;
    }
  }

  return partialFallback;
}
