import type { EnvironmentId, ServerProvider, ServerProviderUsageWindow } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { environmentIdsKey, refreshUsageLimits } from "@t3tools/client-runtime/state/usage";
import { Link, useMatches, useNavigate } from "@tanstack/react-router";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import { resolveThreadRouteRef } from "../threadRoutes";
import {
  ActivityIcon,
  BookOpenIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ExternalLinkIcon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { environmentPresentations } from "../state/presentation";
import { serverEnvironment } from "../state/server";
import { environmentThreadShells } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { AntigravityIcon, ClaudeAI, OpenAI } from "./Icons";
import { MagiPrimaryMonitor } from "./MagiPrimaryMonitor";
import {
  type MagiDriver,
  collectPresentationProviders,
  quotaPresentations,
  detailWindowLabel,
  providerNeedsLimitsRefresh,
  providerStatusText,
  resolveMagiQuotaEntries,
  selectStripWindows,
  shortWindowLabel,
} from "./MagiQuotaStrip.logic";

const COMPACT_STORAGE_KEY = "magi-quota-compact";
const SEGMENT_DIGITS = [0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f] as const;

const TOKYO_RESET_FORMATTER = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  month: "numeric",
  day: "numeric",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function formatTokyoDate(iso: string | undefined): string {
  if (!iso) return "—";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "—";
  return TOKYO_RESET_FORMATTER.format(new Date(ms));
}

function countdownText(
  resetsAtIso: string | undefined,
  nowMs: number,
  usedPercent?: number,
): string {
  if (!resetsAtIso) return usedPercent === 0 ? "未使用" : "リセット時刻未取得";
  const resetMs = Date.parse(resetsAtIso);
  if (!Number.isFinite(resetMs)) return usedPercent === 0 ? "未使用" : "リセット時刻未取得";
  if (resetMs <= nowMs) return "更新待ち";
  const totalMinutes = Math.ceil((resetMs - nowMs) / 60_000);
  if (totalMinutes >= 1440) {
    const days = Math.floor(totalMinutes / 1440);
    const hours = Math.floor((totalMinutes % 1440) / 60);
    return hours > 0 ? `あと ${days}日${hours}時間` : `あと ${days}日`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours > 0 && mins > 0) return `あと ${hours}時間${mins}分`;
  if (hours > 0) return `あと ${hours}時間`;
  return `あと ${mins}分`;
}

function remainingColorCss(remaining: number | null): string {
  if (remaining === null) return "var(--muted-foreground)";
  if (remaining <= 15) return "var(--destructive-foreground, var(--destructive))";
  if (remaining <= 30) return "var(--warning-foreground, var(--warning))";
  return "var(--primary)";
}

const WINDOW_DURATION_MS: Record<string, number> = {
  session: 5 * 60 * 60 * 1000,
  weekly: 7 * 24 * 60 * 60 * 1000,
  monthly: 30 * 24 * 60 * 60 * 1000,
};

function ProviderLogo({
  driver,
  className = "size-3.5 shrink-0",
}: {
  driver: MagiDriver;
  className?: string;
}) {
  if (driver === "codex") return <OpenAI className={className} aria-hidden="true" />;
  if (driver === "claudeAgent") return <ClaudeAI className={className} aria-hidden="true" />;
  return <AntigravityIcon className={className} aria-hidden="true" />;
}

interface DepletionForecast {
  readonly badgeLabel: "警告" | "注意" | "余裕" | "更新待ち";
  readonly badgeTone: "risk" | "warn" | "safe" | "muted";
  readonly caption: string;
  readonly detail: string | null;
}

function formatShortDuration(ms: number): string {
  const totalMinutes = Math.max(1, Math.ceil(ms / 60_000));
  if (totalMinutes >= 1440) {
    const days = Math.floor(totalMinutes / 1440);
    const hours = Math.floor((totalMinutes % 1440) / 60);
    return hours > 0 ? `あと ${days}日${hours}時間` : `あと ${days}日`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours > 0 && mins > 0) return `あと ${hours}時間${mins}分`;
  if (hours > 0) return `あと ${hours}時間`;
  return `あと ${mins}分`;
}

function estimateDepletion(window: ServerProviderUsageWindow, nowMs: number): DepletionForecast {
  const resetMs = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
  if (Number.isFinite(resetMs) && resetMs <= nowMs) {
    return { badgeLabel: "更新待ち", badgeTone: "muted", caption: "更新待ち", detail: null };
  }
  const remaining = Math.max(0, Math.min(100, Math.round(100 - window.usedPercent)));
  if (remaining === 0) {
    return { badgeLabel: "警告", badgeTone: "risk", caption: "枯渇済み", detail: "リセット待ち" };
  }

  const durationMs = WINDOW_DURATION_MS[window.kind];
  if (durationMs && Number.isFinite(resetMs) && window.usedPercent > 0) {
    const windowStartMs = resetMs - durationMs;
    const elapsedMs = nowMs - windowStartMs;
    if (elapsedMs > 60_000) {
      const msToDepletion = (remaining / window.usedPercent) * elapsedMs;
      const depletionAtMs = nowMs + msToDepletion;
      if (depletionAtMs < resetMs) {
        const isCritical = remaining <= 15 || msToDepletion <= 60 * 60 * 1000;
        return {
          badgeLabel: isCritical ? "警告" : "注意",
          badgeTone: isCritical ? "risk" : "warn",
          caption: "枯渇見込み",
          detail: `${formatShortDuration(msToDepletion)} (${TOKYO_RESET_FORMATTER.format(new Date(depletionAtMs))})`,
        };
      }
      const badgeTone = remaining <= 15 ? "risk" : remaining <= 30 ? "warn" : "safe";
      const badgeLabel = badgeTone === "risk" ? "警告" : badgeTone === "warn" ? "注意" : "余裕";
      return {
        badgeLabel,
        badgeTone,
        caption: "枯渇予測なし",
        detail: null,
      };
    }
  }

  if (remaining <= 15) {
    return { badgeLabel: "警告", badgeTone: "risk", caption: "残量わずか", detail: null };
  }
  if (remaining <= 30) {
    return { badgeLabel: "注意", badgeTone: "warn", caption: "消費注意", detail: null };
  }
  return { badgeLabel: "余裕", badgeTone: "safe", caption: "枯渇予測なし", detail: null };
}

function badgeClasses(tone: DepletionForecast["badgeTone"]): string {
  if (tone === "risk") return "border-destructive/70 bg-destructive/15 text-destructive-foreground";
  if (tone === "warn") return "border-warning/70 bg-warning/15 text-warning-foreground";
  if (tone === "safe")
    return "border-emerald-500/60 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300";
  return "border-border bg-secondary text-muted-foreground";
}

function SevenSegmentDigit({ digit, color }: { readonly digit: number; readonly color: string }) {
  const mask = SEGMENT_DIGITS[digit] ?? 0;
  const on = (bit: number) => ((mask & (1 << bit)) !== 0 ? 1 : 0.13);
  return (
    <svg viewBox="0 0 14 24" width="11" height="19" aria-hidden="true" className="shrink-0">
      {/* a (top) */}
      <polygon points="2,1 12,1 10.5,3.4 3.5,3.4" fill={color} fillOpacity={on(0)} />
      {/* b (top-right) */}
      <polygon points="12.5,1.8 13.5,3.2 13.5,11 12,11.6 10.7,10.2 10.7,3.8" fill={color} fillOpacity={on(1)} />
      {/* c (bottom-right) */}
      <polygon points="12,12.4 13.5,13 13.5,20.8 12.5,22.2 10.7,20.2 10.7,13.8" fill={color} fillOpacity={on(2)} />
      {/* d (bottom) */}
      <polygon points="3.5,20.6 10.5,20.6 12,23 2,23" fill={color} fillOpacity={on(3)} />
      {/* e (bottom-left) */}
      <polygon points="2,12.4 3.3,13.8 3.3,20.2 1.5,22.2 0.5,20.8 0.5,13" fill={color} fillOpacity={on(4)} />
      {/* f (top-left) */}
      <polygon points="1.5,1.8 3.3,3.8 3.3,10.2 2,11.6 0.5,11 0.5,3.2" fill={color} fillOpacity={on(5)} />
      {/* g (middle) */}
      <polygon points="2.5,12 3.8,10.8 10.2,10.8 11.5,12 10.2,13.2 3.8,13.2" fill={color} fillOpacity={on(6)} />
    </svg>
  );
}

function DigitalPercent({
  remaining,
  compact,
}: {
  readonly remaining: number | null;
  readonly compact: boolean;
}) {
  const color = remainingColorCss(remaining);
  if (remaining === null) {
    return (
      <span className="font-mono text-sm font-bold" style={{ color }}>
        —
      </span>
    );
  }
  if (compact) {
    return (
      <span className="font-mono text-xs font-bold tabular-nums" style={{ color }}>
        {remaining}%
      </span>
    );
  }
  const chars = String(remaining).split("");
  return (
    <span
      className="inline-flex items-end gap-[2px]"
      role="img"
      aria-label={`残り ${remaining}%`}
      style={{ color }}
    >
      {chars.map((ch, idx) =>
        ch >= "0" && ch <= "9" ? (
          <SevenSegmentDigit key={`${idx}-${ch}`} digit={Number(ch)} color={color} />
        ) : (
          <span key={`${idx}-${ch}`} className="font-mono text-[11px] leading-none font-bold">
            {ch}
          </span>
        ),
      )}
      <span className="ml-0.5 font-mono text-[10px] leading-none font-bold">%</span>
    </span>
  );
}

export function MagiQuotaStrip() {
  const allPresentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const primaryId = useAtomValue(primaryEnvironmentIdAtom);
  const threadHost = useMatches({
    select: (matches) => resolveThreadRouteRef(matches.at(-1)?.params ?? {})?.environmentId,
  });
  const presentations = quotaPresentations(allPresentations, threadHost ?? primaryId);
  const visibleThreads = useAtomValue(environmentThreadShells.visibleThreadShellsAtom);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const navigate = useNavigate();

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [refreshingLimits, setRefreshingLimits] = useState(false);
  const refreshingLimitsRef = useRef(false);
  const [compact, setCompact] = useState(() => {
    // Expanded, the cards take about half of a phone screen, so narrow screens start folded.
    const narrow = window.matchMedia("(max-width: 639px)").matches;
    try {
      const stored = window.localStorage.getItem(COMPACT_STORAGE_KEY);
      return stored === null ? narrow : stored === "1";
    } catch {
      return narrow;
    }
  });
  const [monitorOpen, setMonitorOpen] = useState(false);
  const [usageDetailOpen, setUsageDetailOpen] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [libraryTab, setLibraryTab] = useState<"skills" | "library" | "proposals">("skills");
  const [libraryQuery, setLibraryQuery] = useState("");
  const [libraryData, setLibraryData] = useState<{
    readonly root: string;
    readonly exists: boolean;
    readonly knowledge: ReadonlyArray<{ readonly path: string; readonly title: string; readonly excerpt: string }>;
    readonly library: ReadonlyArray<{ readonly path: string; readonly title: string; readonly excerpt: string }>;
    readonly proposals: ReadonlyArray<{
      readonly id: string;
      readonly title: string;
      readonly source: string;
      readonly author: string;
      readonly createdAt: string;
      readonly status: string;
    }>;
    readonly approvedSkills: ReadonlyArray<{ readonly name: string; readonly description: string }>;
  } | null>(null);
  const [libraryError, setLibraryError] = useState<string | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!monitorOpen && !usageDetailOpen && !libraryOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMonitorOpen(false);
        setUsageDetailOpen(false);
        setLibraryOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [monitorOpen, usageDetailOpen, libraryOpen]);

  useEffect(() => {
    if (!libraryOpen) return;
    let cancelled = false;
    setLibraryError(null);
    void fetch("/api/magi/library")
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as typeof libraryData;
      })
      .then((data) => {
        if (!cancelled) setLibraryData(data);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setLibraryError(err instanceof Error ? err.message : "読み込みに失敗しました");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [libraryOpen]);

  const toggleCompact = () => {
    const next = !compact;
    setCompact(next);
    try {
      window.localStorage.setItem(COMPACT_STORAGE_KEY, next ? "1" : "0");
    } catch {}
  };

  const presentationItems = collectPresentationProviders(presentations);
  const providers: ReadonlyArray<ServerProvider> = presentationItems.map((item) => item.provider);
  const quotaEntries = resolveMagiQuotaEntries(presentationItems);

  const connectedEnvironmentIds: ReadonlyArray<EnvironmentId> = [...presentations.entries()]
    .filter(
      ([, presentation]) =>
        presentation.connection.phase === "connected" && presentation.serverConfig !== null,
    )
    .map(([environmentId]) => environmentId);

  const environmentsNeedingLimitsKey = environmentIdsKey(
    [...presentations.entries()]
      .filter(
        ([, presentation]) =>
          presentation.connection.phase === "connected" &&
          presentation.serverConfig !== null &&
          presentation.serverConfig.providers.some(providerNeedsLimitsRefresh),
      )
      .map(([environmentId]) => environmentId),
  );

  const runLimitsRefresh = (automatic: boolean) => {
    const targetIds = connectedEnvironmentIds;
    if (targetIds.length === 0) return;
    if (!automatic) {
      if (refreshingLimitsRef.current) return;
      refreshingLimitsRef.current = true;
      setRefreshingLimits(true);
    }
    void Promise.all(
      targetIds.map((environmentId) =>
        refreshUsageLimits(
          environmentId,
          () => refreshProviders({ environmentId, input: { limitsOnly: true } }),
          automatic,
        ),
      ),
    ).finally(() => {
      setNowMs(Date.now());
      if (!automatic) {
        refreshingLimitsRef.current = false;
        setRefreshingLimits(false);
      }
    });
  };

  const autoRefreshLimits = useEffectEvent(() => {
    runLimitsRefresh(true);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes missing or failed provider usage limits once per cooldown window
  useEffect(() => {
    if (environmentsNeedingLimitsKey) {
      autoRefreshLimits();
    }
  }, [environmentsNeedingLimitsKey]);

  const expandedGridColsClass =
    quotaEntries.length <= 3
      ? "sm:grid-cols-3"
      : quotaEntries.length === 4
        ? "sm:grid-cols-2 xl:grid-cols-4"
        : "sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4";

  const detailGridColsClass =
    quotaEntries.length <= 3 ? "sm:grid-cols-3" : "sm:grid-cols-2 lg:grid-cols-3";

  const jumpToThread = (thread: (typeof visibleThreads)[number]) => {
    setMonitorOpen(false);
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: thread.environmentId, threadId: thread.id },
    });
  };

  return (
    <>
      <div
        data-magi-quota-strip=""
        className="relative z-20 shrink-0 border-b border-border bg-card/95 text-foreground backdrop-blur-xs"
      >
        {/* Top bar aligned with --workspace-topbar-height so fixed PanelLayoutControls sit cleanly in the right gutter */}
        <div className="flex min-h-[var(--workspace-topbar-height)] flex-nowrap items-center justify-between gap-x-1.5 py-1 pr-28 pl-11 sm:flex-wrap sm:gap-x-3 sm:gap-y-1.5 sm:px-4 sm:py-1.5 sm:pr-40 sm:group-data-[sidebar-state=collapsed]/sidebar-wrapper:pl-12">
          {compact ? (
            <div className="flex min-w-0 flex-nowrap items-center gap-x-2 overflow-hidden sm:flex-wrap sm:gap-x-4 sm:gap-y-1">
              {quotaEntries.map((entry) => {
                const { provider, slot } = entry;
                const windows = provider?.usageLimits?.windows ?? [];
                const visibleWindows = selectStripWindows(slot.driver, windows);
                const statusText = providerStatusText(provider, { refreshing: refreshingLimits });
                const unavailableMessage = provider?.usageLimits?.unavailable?.message;
                return (
                  <div
                    key={entry.key}
                    className="inline-flex shrink-0 items-center gap-1 text-xs sm:gap-2"
                  >
                    <Link
                      to="/settings/providers"
                      className="inline-flex h-5 items-center gap-1 rounded-[3px] border bg-background px-1 font-mono text-[9.5px] font-bold sm:px-1.5"
                      style={{
                        borderColor: entry.accentHex,
                        color: entry.accentHex,
                      }}
                      title={`${entry.label} の設定を開く`}
                    >
                      <ProviderLogo driver={slot.driver} className="hidden size-3 shrink-0 sm:inline-block" />
                      <span>{entry.shortCode}</span>
                    </Link>
                    {visibleWindows.length > 0 ? (
                      <div className="inline-flex items-center gap-2">
                        {visibleWindows.map((win, winIndex) => {
                          const remaining =
                            win.resetsAt && Date.parse(win.resetsAt) <= nowMs
                              ? null
                              : Math.max(0, Math.min(100, Math.round(100 - win.usedPercent)));
                          return (
                            <span
                              key={win.id}
                              className={
                                winIndex === 0
                                  ? "inline-flex items-baseline gap-1"
                                  : "hidden items-baseline gap-1 sm:inline-flex"
                              }
                              title={`${entry.label} · ${shortWindowLabel(win)} / リセット ${formatTokyoDate(win.resetsAt)}`}
                            >
                              <DigitalPercent remaining={remaining} compact />
                              <span className="hidden text-[10px] text-muted-foreground sm:inline">
                                {countdownText(win.resetsAt, nowMs, win.usedPercent).replace(/^あと\s*/, "")}
                              </span>
                            </span>
                          );
                        })}
                      </div>
                    ) : (
                      <Link
                        to="/settings/providers"
                        title={unavailableMessage ?? `${entry.label}: ${statusText}`}
                        className="hidden text-[11px] text-muted-foreground hover:text-foreground sm:inline"
                      >
                        {statusText}
                      </Link>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="flex min-w-0 items-center gap-2 truncate font-mono text-[10.5px] font-semibold tracking-[0.14em] text-muted-foreground uppercase">
              <span className="inline-block size-1.5 shrink-0 rounded-full bg-primary" aria-hidden="true" />
              <span className="truncate">MAGI QUOTA MONITOR</span>
            </div>
          )}
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => runLimitsRefresh(false)}
              disabled={refreshingLimits || connectedEnvironmentIds.length === 0}
              aria-label="使用量を更新"
              title="使用量を更新"
              className="inline-flex items-center gap-1 rounded-[3px] border border-border bg-secondary px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground hover:border-primary/60 hover:text-foreground disabled:opacity-50"
            >
              <RefreshCwIcon className={`size-3 ${refreshingLimits ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={() => setMonitorOpen(true)}
              className="hidden items-center gap-1 rounded-[3px] border border-border bg-secondary px-2 py-0.5 text-[11px] font-medium text-primary hover:border-primary/60 hover:bg-accent sm:inline-flex"
            >
              <ActivityIcon className="size-3" />
              主モニター
            </button>
            <button
              type="button"
              onClick={() => setLibraryOpen(true)}
              className="hidden items-center gap-1 rounded-[3px] border border-border bg-secondary px-2 py-0.5 text-[11px] font-medium text-primary hover:border-primary/60 hover:bg-accent sm:inline-flex"
            >
              <BookOpenIcon className="size-3" />
              Library / スキル
            </button>
            <button
              type="button"
              onClick={() => setUsageDetailOpen(true)}
              className="hidden items-center gap-1 rounded-[3px] border border-border bg-secondary px-2 py-0.5 text-[11px] font-medium text-primary hover:border-primary/60 hover:bg-accent sm:inline-flex"
            >
              詳細を開く ↗
            </button>
            <button
              type="button"
              onClick={toggleCompact}
              aria-expanded={!compact}
              aria-label={compact ? "MAGI メニューを展開" : "MAGI メニューを折りたたむ"}
              className="inline-flex items-center gap-1 rounded-[3px] border border-border bg-secondary px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground hover:border-primary/60 hover:text-foreground sm:px-2"
            >
              <span className="hidden sm:inline">{compact ? "展開" : "折りたたむ"}</span>
              {compact ? (
                <ChevronDownIcon className="size-3" />
              ) : (
                <ChevronUpIcon className="size-3" />
              )}
            </button>
          </div>
        </div>

        {/* Expanded Quota cards */}
        {!compact ? (
          <>
            <div className="flex flex-wrap items-center gap-1.5 px-3 pb-2 sm:hidden">
              <button
                type="button"
                onClick={() => setMonitorOpen(true)}
                className="inline-flex items-center gap-1 rounded-[3px] border border-border bg-secondary px-2 py-0.5 text-[11px] font-medium text-primary hover:border-primary/60 hover:bg-accent"
              >
                <ActivityIcon className="size-3" />
                主モニター
              </button>
              <button
                type="button"
                onClick={() => setLibraryOpen(true)}
                className="inline-flex items-center gap-1 rounded-[3px] border border-border bg-secondary px-2 py-0.5 text-[11px] font-medium text-primary hover:border-primary/60 hover:bg-accent"
              >
                <BookOpenIcon className="size-3" />
                Library / スキル
              </button>
              <button
                type="button"
                onClick={() => setUsageDetailOpen(true)}
                className="inline-flex items-center gap-1 rounded-[3px] border border-border bg-secondary px-2 py-0.5 text-[11px] font-medium text-primary hover:border-primary/60 hover:bg-accent"
              >
                詳細を開く ↗
              </button>
            </div>
            <div className={`grid grid-cols-1 gap-2 px-4 pb-2.5 ${expandedGridColsClass}`}>
              {quotaEntries.map((entry) => {
                const { provider, slot } = entry;
                const windows = provider?.usageLimits?.windows ?? [];
                const visibleWindows = selectStripWindows(slot.driver, windows);
                const statusText = providerStatusText(provider, { refreshing: refreshingLimits });
                const unavailableMessage = provider?.usageLimits?.unavailable?.message;

                return (
                  <article
                    key={entry.key}
                    className="relative min-w-0 border border-border bg-background/90 px-3 py-2"
                  >
                    {/* Corner brackets (MAGI-UI-Preview style) */}
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute -top-px -left-px size-2 border-t border-l"
                      style={{ borderColor: entry.accentHex }}
                    />
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute -right-px -bottom-px size-2 border-r border-b"
                      style={{ borderColor: entry.accentHex }}
                    />
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <h3
                        className="inline-flex min-w-0 items-center gap-1.5 border-l-[3px] pl-2 font-serif text-xs font-bold tracking-[0.08em] uppercase"
                        style={{ borderColor: entry.accentHex, color: entry.accentHex }}
                        title={entry.label}
                      >
                        <ProviderLogo driver={slot.driver} className="size-3.5 shrink-0" />
                        <span className="truncate">{entry.label}</span>
                      </h3>
                      <Link
                        to="/settings/providers"
                        className="shrink-0 truncate text-[10.5px] text-muted-foreground hover:text-foreground"
                        title={unavailableMessage}
                      >
                        {statusText}
                      </Link>
                    </div>
                    {visibleWindows.length > 0 ? (
                      <div className="grid grid-cols-2 gap-1.5">
                        {visibleWindows.map((win) => {
                          const isExpired = Boolean(win.resetsAt && Date.parse(win.resetsAt) <= nowMs);
                          const remaining = isExpired
                            ? null
                            : Math.max(0, Math.min(100, Math.round(100 - win.usedPercent)));
                          const forecast = estimateDepletion(win, nowMs);
                          const captionColor =
                            forecast.badgeTone === "risk"
                              ? "text-destructive-foreground"
                              : forecast.badgeTone === "warn"
                                ? "text-warning-foreground"
                                : forecast.badgeTone === "safe"
                                  ? "text-emerald-700 dark:text-emerald-300"
                                  : "text-muted-foreground";
                          return (
                            <div
                              key={win.id}
                              className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] border border-border/80 bg-card/80"
                              title={`リセット: ${formatTokyoDate(win.resetsAt)}`}
                            >
                              <div className="min-w-0 px-2 py-1.5">
                                <div className="truncate text-[10px] font-bold text-muted-foreground">
                                  {shortWindowLabel(win)}
                                </div>
                                <div className="mt-1">
                                  <DigitalPercent remaining={remaining} compact={false} />
                                </div>
                              </div>
                              <div className="flex min-w-0 flex-col justify-center gap-1 border-l border-border/70 px-2 py-1.5">
                                <div>
                                  <span
                                    className={`inline-block rounded-[2px] border px-1.5 py-0.5 text-[9.5px] leading-none font-bold ${badgeClasses(forecast.badgeTone)}`}
                                  >
                                    {forecast.badgeLabel}
                                  </span>
                                </div>
                                <div className={`truncate text-[10px] font-bold ${captionColor}`}>
                                  {forecast.caption}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div
                        className="truncate py-1 text-[11px] text-muted-foreground"
                        title={unavailableMessage}
                      >
                        {unavailableMessage
                          ? `${statusText}（${unavailableMessage}）`
                          : `利用枠未取得（${statusText}）`}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          </>
        ) : null}
      </div>

      {/* Primary Monitor Overlay Modal (Old MAGI Primary Monitor layout, live MAGIv3 data) */}
      {monitorOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="MAGI 主モニター"
          className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/80 p-3 backdrop-blur-xs"
          onClick={() => setMonitorOpen(false)}
        >
          <div className="w-full max-w-6xl" onClick={(e) => e.stopPropagation()}>
            <MagiPrimaryMonitor
              providers={providers}
              threads={visibleThreads}
              nowMs={nowMs}
              onClose={() => setMonitorOpen(false)}
              onSelectThread={jumpToThread}
              onOpenSettings={() => {
                setMonitorOpen(false);
                void navigate({ to: "/settings/providers" });
              }}
              onOpenUsage={() => {
                setMonitorOpen(false);
                void navigate({ to: "/usage" });
              }}
            />
          </div>
        </div>
      ) : null}

      {/* Usage Detail Modal */}
      {usageDetailOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="利用枠の詳細"
          className="fixed inset-0 z-50 grid place-items-center bg-black/70 p-4 backdrop-blur-xs"
          onClick={() => setUsageDetailOpen(false)}
        >
          <div
            className="flex max-h-[85vh] w-full max-w-4xl flex-col border border-border bg-card text-foreground shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <header className="flex items-center justify-between border-b border-primary/70 bg-background px-4 py-3">
              <div>
                <h2 className="font-serif text-base font-bold tracking-[0.08em] text-foreground">
                  利用枠詳細
                </h2>
                <p className="text-[11px] text-muted-foreground">
                  各プロバイダーの残量とリセット日時（東京時間）
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => runLimitsRefresh(false)}
                  disabled={refreshingLimits || connectedEnvironmentIds.length === 0}
                  className="inline-flex items-center gap-1 rounded-[3px] border border-border bg-secondary px-2.5 py-1 text-xs text-muted-foreground hover:border-primary hover:text-foreground disabled:opacity-50"
                >
                  <RefreshCwIcon className={`size-3 ${refreshingLimits ? "animate-spin" : ""}`} />
                  更新
                </button>
                <Link
                  to="/usage"
                  onClick={() => setUsageDetailOpen(false)}
                  className="inline-flex items-center gap-1 rounded-[3px] border border-border bg-secondary px-2.5 py-1 text-xs text-primary hover:border-primary"
                >
                  利用量ページを開く
                  <ExternalLinkIcon className="size-3" />
                </Link>
                <button
                  type="button"
                  onClick={() => setUsageDetailOpen(false)}
                  aria-label="詳細を閉じる"
                  className="rounded-[3px] border border-border bg-secondary p-1 text-muted-foreground hover:text-foreground"
                >
                  <XIcon className="size-4" />
                </button>
              </div>
            </header>
            <div className={`grid grid-cols-1 gap-3 overflow-y-auto p-4 ${detailGridColsClass}`}>
              {quotaEntries.map((entry) => {
                const { provider } = entry;
                const windows = provider?.usageLimits?.windows ?? [];
                const statusText = providerStatusText(provider, { refreshing: refreshingLimits });
                const unavailableMessage = provider?.usageLimits?.unavailable?.message;
                return (
                  <article
                    key={entry.key}
                    className="border border-border bg-background p-3"
                  >
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <h3
                        className="truncate border-l-[3px] pl-2 font-serif text-sm font-bold uppercase"
                        style={{ borderColor: entry.accentHex, color: entry.accentHex }}
                        title={entry.label}
                      >
                        {entry.label}
                      </h3>
                      <span className="shrink-0 text-[11px] text-muted-foreground">
                        {statusText}
                      </span>
                    </div>
                    {windows.length === 0 ? (
                      <p className="text-xs text-muted-foreground">
                        {unavailableMessage ? `${statusText}（${unavailableMessage}）` : "利用枠未取得"}
                      </p>
                    ) : (
                      <div className="grid gap-2">
                        {windows.map((win) => {
                          const isExpired = Boolean(
                            win.resetsAt && Date.parse(win.resetsAt) <= nowMs,
                          );
                          const remaining = isExpired
                            ? null
                            : Math.max(0, Math.min(100, Math.round(100 - win.usedPercent)));
                          const forecast = estimateDepletion(win, nowMs);
                          return (
                            <div
                              key={win.id}
                              className="border border-border/80 bg-card p-2"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[11px] font-bold text-muted-foreground">
                                  {detailWindowLabel(win, windows)}
                                </span>
                                <span
                                  className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] leading-none font-bold ${badgeClasses(forecast.badgeTone)}`}
                                >
                                  {forecast.badgeLabel}
                                </span>
                              </div>
                              <div className="my-1">
                                <DigitalPercent remaining={remaining} compact={false} />
                              </div>
                              <div className="text-[11px] text-foreground">
                                {countdownText(win.resetsAt, nowMs, win.usedPercent)}
                              </div>
                              <div className="mt-0.5 font-mono text-[10.5px] text-muted-foreground">
                                リセット {formatTokyoDate(win.resetsAt)}
                              </div>
                              <div className="mt-1 text-[10.5px] font-semibold text-primary">
                                {forecast.caption}
                                {forecast.detail ? ` : ${forecast.detail}` : ""}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          </div>
        </div>
      ) : null}

      {/* Library / Skills / Hermes Proposals Modal */}
      {libraryOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="MAGI Library とスキル管理"
          className="fixed inset-0 z-50 grid place-items-center bg-black/70 p-4 backdrop-blur-xs"
          onClick={() => setLibraryOpen(false)}
        >
          <div
            className="flex max-h-[85vh] w-full max-w-4xl flex-col border border-border bg-card text-foreground shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <header className="flex items-center justify-between border-b border-primary/70 bg-background px-4 py-3">
              <div>
                <h2 className="font-serif text-base font-bold tracking-[0.08em] text-foreground">
                  MAGI LIBRARY / SKILLS
                </h2>
                <p className="text-[11px] text-muted-foreground">
                  {libraryData?.root ?? "共有ライブラリ・承認済みスキル・Hermes 提案候補"}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setLibraryOpen(false)}
                aria-label="Library を閉じる"
                className="rounded-[3px] border border-border bg-secondary p-1 text-muted-foreground hover:text-foreground"
              >
                <XIcon className="size-4" />
              </button>
            </header>

            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-background/60 px-4 py-2">
              <div className="flex items-center gap-1.5">
                {(
                  [
                    ["skills", "スキル"],
                    ["library", "Library / 知識"],
                    [
                      "proposals",
                      `Hermes 提案 (${libraryData?.proposals.filter((p) => p.status === "pending").length ?? 0})`,
                    ],
                  ] as const
                ).map(([tab, label]) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setLibraryTab(tab)}
                    className={`rounded-[3px] border px-2.5 py-1 text-xs font-semibold ${
                      libraryTab === tab
                        ? "border-primary bg-accent text-primary"
                        : "border-border bg-secondary text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <input
                type="search"
                value={libraryQuery}
                onChange={(e) => setLibraryQuery(e.target.value)}
                placeholder="絞り込み…"
                className="w-52 rounded-[3px] border border-border bg-background px-2.5 py-1 text-xs text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none"
              />
            </div>

            <div className="flex-1 overflow-y-auto p-4">
              {libraryError ? (
                <p className="mb-3 border border-destructive/60 bg-destructive/15 px-3 py-2 text-xs text-destructive-foreground">
                  Library API に接続できませんでした（{libraryError}）。プロバイダースキルのみ表示します。
                </p>
              ) : null}

              {libraryTab === "skills" ? (
                <div className="grid gap-3">
                  <div>
                    <h3 className="mb-1.5 text-xs font-bold text-primary">
                      承認済み共有スキル（MAGI Library）
                    </h3>
                    {(libraryData?.approvedSkills ?? []).filter((s) =>
                      `${s.name} ${s.description}`.toLowerCase().includes(libraryQuery.toLowerCase()),
                    ).length === 0 ? (
                      <p className="text-xs text-muted-foreground">承認済み共有スキルはありません。</p>
                    ) : (
                      <div className="grid gap-1.5 sm:grid-cols-2">
                        {(libraryData?.approvedSkills ?? [])
                          .filter((s) =>
                            `${s.name} ${s.description}`
                              .toLowerCase()
                              .includes(libraryQuery.toLowerCase()),
                          )
                          .map((skill) => (
                            <div
                              key={skill.name}
                              className="border border-border bg-background p-2.5"
                            >
                              <div className="font-mono text-xs font-bold text-foreground">
                                {skill.name}
                              </div>
                              {skill.description ? (
                                <p className="mt-1 text-[11px] text-muted-foreground">
                                  {skill.description}
                                </p>
                              ) : null}
                            </div>
                          ))}
                      </div>
                    )}
                  </div>

                  <div>
                    <h3 className="mb-1.5 text-xs font-bold text-primary">
                      接続済みプロバイダーの検出スキル
                    </h3>
                    <div className="grid gap-2">
                      {providers.map((provider) => {
                        const skills = (provider.skills ?? []).filter((s) =>
                          `${s.name} ${s.description ?? ""}`
                            .toLowerCase()
                            .includes(libraryQuery.toLowerCase()),
                        );
                        if (skills.length === 0) return null;
                        return (
                          <div
                            key={provider.instanceId}
                            className="border border-border bg-background p-2.5"
                          >
                            <div className="mb-1.5 text-xs font-bold text-foreground">
                              {provider.displayName ?? provider.driver} ({skills.length})
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {skills.slice(0, 24).map((skill) => (
                                <span
                                  key={`${provider.instanceId}:${skill.name}`}
                                  title={skill.description ?? skill.name}
                                  className="rounded-[3px] border border-border bg-secondary px-2 py-0.5 font-mono text-[10.5px] text-muted-foreground"
                                >
                                  {skill.name}
                                </span>
                              ))}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              ) : null}

              {libraryTab === "library" ? (
                <div className="grid gap-2">
                  {[...(libraryData?.library ?? []), ...(libraryData?.knowledge ?? [])]
                    .filter((doc) =>
                      `${doc.title} ${doc.path} ${doc.excerpt}`
                        .toLowerCase()
                        .includes(libraryQuery.toLowerCase()),
                    )
                    .map((doc) => (
                      <article
                        key={doc.path}
                        className="border border-border bg-background p-3"
                      >
                        <div className="flex items-baseline justify-between gap-2">
                          <h3 className="text-sm font-semibold text-foreground">{doc.title}</h3>
                          <span className="font-mono text-[10.5px] text-muted-foreground">{doc.path}</span>
                        </div>
                        {doc.excerpt ? (
                          <p className="mt-1 text-xs text-muted-foreground">{doc.excerpt}</p>
                        ) : null}
                      </article>
                    ))}
                  {[...(libraryData?.library ?? []), ...(libraryData?.knowledge ?? [])].length ===
                  0 ? (
                    <p className="py-6 text-center text-xs text-muted-foreground">
                      Library / knowledge 文書はまだ登録されていません。
                    </p>
                  ) : null}
                </div>
              ) : null}

              {libraryTab === "proposals" ? (
                <div className="grid gap-2">
                  {(libraryData?.proposals ?? [])
                    .filter((p) =>
                      `${p.title} ${p.source} ${p.author}`
                        .toLowerCase()
                        .includes(libraryQuery.toLowerCase()),
                    )
                    .map((proposal) => (
                      <article
                        key={proposal.id}
                        className="border border-border bg-background p-3"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="text-sm font-semibold text-foreground">{proposal.title}</h3>
                          <span className="rounded-[3px] border border-primary bg-accent px-2 py-0.5 font-mono text-[10.5px] text-primary">
                            {proposal.status}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap gap-3 text-[11px] text-muted-foreground">
                          <span>ID: {proposal.id}</span>
                          {proposal.author ? <span>提案者: {proposal.author}</span> : null}
                          {proposal.source ? <span>出典: {proposal.source}</span> : null}
                        </div>
                      </article>
                    ))}
                  {(libraryData?.proposals ?? []).length === 0 ? (
                    <p className="py-6 text-center text-xs text-muted-foreground">
                      Hermes からの未処理提案はありません。
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
