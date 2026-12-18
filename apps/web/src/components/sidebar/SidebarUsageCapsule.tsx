import { useAtomValue } from "@effect/atom-react";
import { UsageProviderKind } from "@t3tools/contracts";
import { refreshUsageLimits } from "@t3tools/client-runtime/state/usage";
import { cursorUsageWindowDetails, formatResetsIn } from "@t3tools/shared/usageLimitsCopy";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { ArrowDownIcon, ArrowUpIcon, ArrowUpRightIcon, ChartNoAxesColumnIcon } from "lucide-react";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { memo, type ReactNode, useEffect, useRef, useState } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenuButton, SidebarMenuItem, useSidebarMobile } from "../ui/sidebar";
import { PROVIDER_ORDER } from "../usage/usageProviders";
import {
  collectSidebarUsageEntries,
  moveUsageProviderOrder,
  SIDEBAR_USAGE_ORDER_STORAGE_KEY,
  type SidebarUsageProviderEntry,
  type SidebarUsageWindowItem,
} from "./SidebarUsageCapsule.logic";
import { MonochromeUsageProviderIcon } from "./SidebarUsageIcons";

const UsageProviderOrderSchema = Schema.Array(UsageProviderKind);
const RING_RADIUS = 7.25;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const HOVER_OPEN_DELAY_MS = 100;
const HOVER_CLOSE_DELAY_MS = 120;

function UsageRing({
  kind,
  percent,
  isGray,
}: {
  readonly kind: UsageProviderKind;
  readonly percent: number | null;
  readonly isGray: boolean;
}) {
  const clamped = percent === null ? 0 : Math.max(0, Math.min(100, percent));
  const strokeDashoffset = RING_CIRCUMFERENCE * (1 - clamped / 100);
  return (
    <span className="relative inline-grid size-4 shrink-0 place-items-center">
      <svg aria-hidden="true" viewBox="0 0 16 16" className="block size-full -rotate-90">
        <circle
          cx="8"
          cy="8"
          r={RING_RADIUS}
          fill="none"
          strokeWidth="1.5"
          className={cn("stroke-muted-foreground/30", isGray && "opacity-70")}
        />
        {!isGray && percent !== null && clamped > 0 ? (
          <circle
            cx="8"
            cy="8"
            r={RING_RADIUS}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeDasharray={RING_CIRCUMFERENCE}
            strokeDashoffset={strokeDashoffset}
          />
        ) : null}
      </svg>
      <span
        className={cn(
          "pointer-events-none absolute grid size-2 place-items-center text-foreground",
          isGray && "opacity-45",
        )}
      >
        <MonochromeUsageProviderIcon kind={kind} className="size-full" />
      </span>
    </span>
  );
}

function PopoverUsageRow({
  entry,
  item,
  now,
  compact = false,
}: {
  readonly entry: SidebarUsageProviderEntry;
  readonly item: SidebarUsageWindowItem;
  readonly now: number;
  readonly compact?: boolean | undefined;
}) {
  const m = useMessages();
  const details =
    entry.driver === "cursor" && item.pool
      ? cursorUsageWindowDetails(item.id, item.pool, m)
      : undefined;
  const label = details?.label ?? item.label;
  const resetsIn = formatResetsIn(item.window, now, m, "refill");
  const isMuted = entry.status !== "ok";
  const track = (
    <div className="relative h-5.5">
      <div className="absolute inset-x-0 top-[7px] bottom-[7px] rounded-full bg-muted" />
      {item.displayedPercent > 0 ? (
        <div
          className={cn(
            "absolute top-[7px] bottom-[7px] left-0 rounded-full",
            isMuted && "opacity-45",
          )}
          style={{ width: `${item.displayedPercent}%`, backgroundColor: entry.color }}
        />
      ) : null}
    </div>
  );
  const resetCell = (
    <div
      className={cn(
        "justify-self-end text-right text-2xs whitespace-nowrap text-muted-foreground tabular-nums",
        compact && resetsIn && "ps-4",
      )}
    >
      {resetsIn ?? ""}
    </div>
  );

  if (compact) {
    return (
      <div className="col-span-4 grid grid-cols-subgrid items-center py-0.5 text-xs">
        <span className="max-w-48 truncate text-muted-foreground">{label}</span>
        <span
          className={cn(
            "ps-9 pe-4 text-right font-medium tabular-nums",
            isMuted ? "text-muted-foreground" : "text-foreground",
          )}
        >
          {item.displayedPercent}%
        </span>
        {track}
        {resetCell}
      </div>
    );
  }

  return (
    <div className="grid grid-cols-[minmax(0,13.5rem)_minmax(5rem,1fr)_5.75rem] items-center gap-x-4 py-0.5">
      <div className="flex min-w-0 items-center gap-2 text-xs">
        <span className="truncate text-muted-foreground">{label}</span>
        <span
          className={cn(
            "ms-auto shrink-0 font-medium tabular-nums",
            isMuted ? "text-muted-foreground" : "text-foreground",
          )}
        >
          {item.displayedPercent}%
        </span>
      </div>
      {track}
      {resetCell}
    </div>
  );
}

function entryNoticeText(entry: SidebarUsageProviderEntry, gt: ReturnType<typeof useGT>): string {
  if (entry.noticeKind === "needsAccess") {
    return gt`Allow usage access on the Usage page to show limits.`;
  }
  if (entry.noticeMessage) return entry.noticeMessage;
  if (entry.noticeKind === "probeFailed") return gt`Could not read limits.`;
  return gt`No limits reported.`;
}

function entryStatusTag(
  entry: SidebarUsageProviderEntry,
  gt: ReturnType<typeof useGT>,
): string | null {
  if (entry.status === "stale") return gt`Stale`;
  if (entry.status === "unread") return gt`Unavailable`;
  return null;
}

function ProviderUsageSection({
  entry,
  now,
  showDivider,
  compact = false,
  rightSlot,
}: {
  readonly entry: SidebarUsageProviderEntry;
  readonly now: number;
  readonly showDivider: boolean;
  readonly compact?: boolean | undefined;
  readonly rightSlot?: ReactNode | undefined;
}) {
  const gt = useGT();
  return (
    <div className={cn(showDivider && "mt-3 border-t border-border/60 pt-3")}>
      <div className="mb-1.5 flex items-center gap-4 font-semibold text-foreground">
        <span className="flex items-center gap-1.5">
          <MonochromeUsageProviderIcon kind={entry.kind} className="size-4 text-foreground" />
          <span>{entry.label}</span>
        </span>
        {rightSlot ? <span className="ms-auto flex items-center gap-1.5">{rightSlot}</span> : null}
      </div>
      {entry.windows.length > 0 ? (
        compact ? (
          <div className="grid grid-cols-[minmax(0,auto)_auto_7.75rem_auto] items-center">
            {entry.windows.map((item) => (
              <PopoverUsageRow key={item.id} entry={entry} item={item} now={now} compact />
            ))}
          </div>
        ) : (
          entry.windows.map((item) => (
            <PopoverUsageRow key={item.id} entry={entry} item={item} now={now} />
          ))
        )
      ) : (
        <p className="py-0.5 text-muted-foreground">{entryNoticeText(entry, gt)}</p>
      )}
    </div>
  );
}

function UsagePopoverFooter({ onOpenUsagePage }: { readonly onOpenUsagePage: () => void }) {
  return (
    <div className="mt-3 border-t border-border/60 pt-2.5">
      <button
        type="button"
        onClick={onOpenUsagePage}
        className="inline-flex cursor-pointer items-center gap-1 font-medium text-primary outline-hidden ring-ring hover:underline focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-inset"
      >
        <span>
          <T>Open usage page</T>
        </span>
        <ArrowUpRightIcon className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

export const SidebarUsageCapsule = memo(function SidebarUsageCapsule() {
  const navigate = useNavigate();
  const gt = useGT();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const [open, setOpen] = useState(false);
  const [hoveredKind, setHoveredKind] = useState<UsageProviderKind | null>(null);
  const [capsuleEl, setCapsuleEl] = useState<HTMLDivElement | null>(null);
  const hoverOpenTimerRef = useRef<number | null>(null);
  const hoverCloseTimerRef = useRef<number | null>(null);

  const [storedOrder, setStoredOrder] = useLocalStorage(
    SIDEBAR_USAGE_ORDER_STORAGE_KEY,
    PROVIDER_ORDER,
    UsageProviderOrderSchema,
  );
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);

  const entries = collectSidebarUsageEntries(presentations, now, showUsed, storedOrder);
  const capsuleEntries = entries.slice(0, 2);
  const visibleKinds = entries.map((entry) => entry.kind);
  const hoveredEntry =
    !open && hoveredKind !== null
      ? (capsuleEntries.find((entry) => entry.kind === hoveredKind) ?? null)
      : null;

  const clearHoverTimers = () => {
    if (hoverOpenTimerRef.current !== null) {
      window.clearTimeout(hoverOpenTimerRef.current);
      hoverOpenTimerRef.current = null;
    }
    if (hoverCloseTimerRef.current !== null) {
      window.clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = null;
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels pending hover open/close timers on unmount
  useEffect(() => {
    return () => {
      if (hoverOpenTimerRef.current !== null) {
        window.clearTimeout(hoverOpenTimerRef.current);
      }
      if (hoverCloseTimerRef.current !== null) {
        window.clearTimeout(hoverCloseTimerRef.current);
      }
    };
  }, []);

  const refreshLimits = () => {
    for (const [environmentId, presentation] of presentations) {
      if (presentation.connection.phase === "connected" && presentation.serverConfig !== null) {
        void refreshUsageLimits(
          environmentId,
          () => refreshProviders({ environmentId, input: { limitsOnly: true, fresh: true } }),
          false,
        );
      }
    }
  };

  const handleRingMouseEnter = (kind: UsageProviderKind) => {
    clearHoverTimers();
    if (open) return;
    if (hoveredKind !== null) {
      setHoveredKind(kind);
      return;
    }
    hoverOpenTimerRef.current = window.setTimeout(() => {
      hoverOpenTimerRef.current = null;
      setHoveredKind(kind);
    }, HOVER_OPEN_DELAY_MS);
  };

  const handleHoverMouseLeave = () => {
    if (hoverOpenTimerRef.current !== null) {
      window.clearTimeout(hoverOpenTimerRef.current);
      hoverOpenTimerRef.current = null;
    }
    if (hoverCloseTimerRef.current !== null) {
      window.clearTimeout(hoverCloseTimerRef.current);
    }
    hoverCloseTimerRef.current = window.setTimeout(() => {
      hoverCloseTimerRef.current = null;
      setHoveredKind(null);
    }, HOVER_CLOSE_DELAY_MS);
  };

  const handleToggleFullPopover = () => {
    clearHoverTimers();
    setHoveredKind(null);
    const nextOpen = !open;
    setOpen(nextOpen);
    if (nextOpen) {
      refreshLimits();
    }
  };

  const handleFullOpenChange = (
    nextOpen: boolean,
    details: { readonly reason: string; readonly event: Event; readonly cancel: () => void },
  ) => {
    if (
      !nextOpen &&
      details.reason === "outside-press" &&
      capsuleEl !== null &&
      details.event.target instanceof Node &&
      capsuleEl.contains(details.event.target)
    ) {
      details.cancel();
      return;
    }
    clearHoverTimers();
    setHoveredKind(null);
    setOpen(nextOpen);
    if (nextOpen) {
      refreshLimits();
    }
  };

  const handleMoveProvider = (kind: UsageProviderKind, direction: -1 | 1) => {
    setStoredOrder((current) => moveUsageProviderOrder(current, visibleKinds, kind, direction));
  };

  const handleOpenUsagePage = () => {
    setOpen(false);
    if (isMobile) {
      setOpenMobile(false);
    }
    void navigate({ to: "/usage" });
  };

  const collapseClass =
    "group-has-[[data-sidebar-update]]/sidebar-footer:gap-0.5 group-has-[[data-sidebar-update]]/sidebar-footer:px-0.5 group-has-[[data-sidebar-undo]]/sidebar-footer:gap-0.5 group-has-[[data-sidebar-undo]]/sidebar-footer:px-0.5 @max-[12.5rem]:gap-0.5 @max-[12.5rem]:px-0.5";
  const ringItemCollapseClass =
    "group-has-[[data-sidebar-update]]/sidebar-footer:px-0.5 group-has-[[data-sidebar-undo]]/sidebar-footer:px-0.5 @max-[12.5rem]:px-0.5";
  const pctCollapseClass =
    "group-has-[[data-sidebar-update]]/sidebar-footer:ml-0 group-has-[[data-sidebar-update]]/sidebar-footer:max-w-0 group-has-[[data-sidebar-update]]/sidebar-footer:opacity-0 group-has-[[data-sidebar-undo]]/sidebar-footer:ml-0 group-has-[[data-sidebar-undo]]/sidebar-footer:max-w-0 group-has-[[data-sidebar-undo]]/sidebar-footer:opacity-0 @max-[12.5rem]:ml-0 @max-[12.5rem]:max-w-0 @max-[12.5rem]:opacity-0";

  const count = entries.length;
  const headerMeta =
    count > 0
      ? showUsed
        ? gt`${plural(
            { count },
            {
              one: part`Used · ${{ count }} source`,
              other: part`Used · ${{ count }} sources`,
            },
          )}`
        : gt`${plural(
            { count },
            {
              one: part`Left · ${{ count }} source`,
              other: part`Left · ${{ count }} sources`,
            },
          )}`
      : null;

  const hoverRightLabel = hoveredEntry
    ? (entryStatusTag(hoveredEntry, gt) ?? (showUsed ? gt`Used` : gt`Left`))
    : null;

  if (capsuleEntries.length === 0) {
    return (
      <SidebarMenuItem className="shrink-0">
        <Popover open={open} onOpenChange={handleFullOpenChange}>
          <SharedTooltipTrigger
            disabled={open}
            render={
              <PopoverTrigger
                render={
                  <SidebarMenuButton aria-label={gt`Usage`} size="icon">
                    <ChartNoAxesColumnIcon />
                  </SidebarMenuButton>
                }
              />
            }
            label={gt`Usage`}
          />
          <PopoverPopup side="top" align="start" sideOffset={8} aria-label={gt`All usage limits`}>
            <div className="flex w-116 max-w-[calc(100vw-3rem)] flex-col text-xs">
              <div className="mb-3 flex items-center justify-between gap-3 border-b border-border/60 pb-2.5">
                <span className="font-semibold text-foreground">
                  <T>All usage limits</T>
                </span>
              </div>
              <p className="py-2 text-muted-foreground">
                <T>No provider on the selected environments reports subscription limits.</T>
              </p>
              <UsagePopoverFooter onOpenUsagePage={handleOpenUsagePage} />
            </div>
          </PopoverPopup>
        </Popover>
      </SidebarMenuItem>
    );
  }

  return (
    <SidebarMenuItem className="shrink-0">
      <div
        ref={setCapsuleEl}
        role="group"
        aria-label={gt`Usage`}
        className={cn(
          "ms-0.5 inline-flex h-6 shrink-0 items-center gap-1 rounded-full border border-sidebar-muted-foreground/40 bg-transparent px-1 text-xs leading-none font-medium whitespace-nowrap text-foreground tabular-nums",
          collapseClass,
        )}
      >
        {capsuleEntries.map((entry) => {
          const isGray = entry.status !== "ok";
          const pctLabel =
            entry.status === "unread" || entry.ringDisplayedPercent === null
              ? // oxlint-disable-next-line t3code/no-em-dash-copy -- missing-quota placeholder
                "—"
              : `${entry.ringDisplayedPercent}%`;
          const isHoverHighlighted = hoveredEntry?.kind === entry.kind;
          return (
            <button
              key={entry.kind}
              type="button"
              aria-label={`${entry.label}: ${pctLabel}`}
              aria-expanded={open}
              onClick={handleToggleFullPopover}
              onMouseEnter={() => handleRingMouseEnter(entry.kind)}
              onMouseLeave={handleHoverMouseLeave}
              className={cn(
                "inline-flex h-4.5 cursor-pointer items-center rounded-full px-1 outline-hidden ring-ring transition-[padding,background-color] duration-150 ease-out hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset motion-reduce:transition-none",
                isHoverHighlighted && "bg-sidebar-row-hover",
                ringItemCollapseClass,
              )}
            >
              <UsageRing kind={entry.kind} percent={entry.ringDisplayedPercent} isGray={isGray} />
              <span
                className={cn(
                  "ml-[3px] inline-block max-w-11 overflow-hidden opacity-100 transition-[max-width,opacity,margin-left] duration-200 ease-out motion-reduce:transition-none",
                  isGray && "text-muted-foreground",
                  pctCollapseClass,
                )}
              >
                {pctLabel}
              </span>
            </button>
          );
        })}
      </div>

      {/* Hover single-provider preview */}
      <Popover open={hoveredEntry !== null} modal={false}>
        <PopoverPopup
          anchor={capsuleEl}
          side="top"
          align="start"
          sideOffset={8}
          initialFocus={false}
          aria-label={hoveredEntry?.label ?? gt`Usage`}
          onMouseEnter={clearHoverTimers}
          onMouseLeave={handleHoverMouseLeave}
        >
          {hoveredEntry ? (
            <div className="flex w-fit min-w-72 max-w-[calc(100vw-3rem)] flex-col text-xs">
              <ProviderUsageSection
                entry={hoveredEntry}
                now={now}
                showDivider={false}
                compact
                rightSlot={
                  hoverRightLabel ? (
                    <span className="text-2xs font-normal text-muted-foreground tabular-nums">
                      {hoverRightLabel}
                    </span>
                  ) : null
                }
              />
            </div>
          ) : null}
        </PopoverPopup>
      </Popover>

      {/* Click full usage limits & ordering popover */}
      <Popover open={open} onOpenChange={handleFullOpenChange}>
        <PopoverPopup
          anchor={capsuleEl}
          side="top"
          align="start"
          sideOffset={8}
          aria-label={gt`All usage limits`}
        >
          <div className="flex w-116 max-w-[calc(100vw-3rem)] flex-col text-xs">
            <div className="mb-3 flex items-center justify-between gap-3 border-b border-border/60 pb-2.5">
              <span className="font-semibold text-foreground">
                <T>All usage limits</T>
              </span>
              {headerMeta ? (
                <span className="text-muted-foreground tabular-nums">{headerMeta}</span>
              ) : null}
            </div>
            <div>
              {entries.map((entry, index) => {
                const statusTag = entryStatusTag(entry, gt);
                const canReorder = entries.length > 1;
                return (
                  <ProviderUsageSection
                    key={entry.kind}
                    entry={entry}
                    now={now}
                    showDivider={index > 0}
                    rightSlot={
                      statusTag || canReorder ? (
                        <>
                          {statusTag ? (
                            <span className="text-2xs font-normal text-muted-foreground">
                              {statusTag}
                            </span>
                          ) : null}
                          {canReorder ? (
                            <span className="inline-flex items-center gap-0.5">
                              <button
                                type="button"
                                aria-label={gt`Move ${{ label: entry.label }} up`}
                                disabled={index === 0}
                                onClick={() => handleMoveProvider(entry.kind, -1)}
                                className="inline-grid size-5.5 cursor-pointer place-items-center rounded-md text-muted-foreground outline-hidden ring-ring transition-colors hover:bg-sidebar-row-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-muted-foreground"
                              >
                                <ArrowUpIcon className="size-3" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                aria-label={gt`Move ${{ label: entry.label }} down`}
                                disabled={index === entries.length - 1}
                                onClick={() => handleMoveProvider(entry.kind, 1)}
                                className="inline-grid size-5.5 cursor-pointer place-items-center rounded-md text-muted-foreground outline-hidden ring-ring transition-colors hover:bg-sidebar-row-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-muted-foreground"
                              >
                                <ArrowDownIcon className="size-3" aria-hidden="true" />
                              </button>
                            </span>
                          ) : null}
                        </>
                      ) : null
                    }
                  />
                );
              })}
            </div>
            <UsagePopoverFooter onOpenUsagePage={handleOpenUsagePage} />
          </div>
        </PopoverPopup>
      </Popover>
    </SidebarMenuItem>
  );
});
