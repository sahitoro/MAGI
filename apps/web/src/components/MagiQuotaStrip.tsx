import type { ServerProvider, ServerProviderUsageWindow } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { environmentPresentations } from "../state/presentation";

const COMPACT_STORAGE_KEY = "magi-quota-compact";
const RING_RADIUS = 13;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

type MagiProviderSlot = {
  readonly driver: "codex" | "claudeAgent" | "antigravity";
  readonly label: string;
  readonly shortCode: string;
  readonly cardClass: string;
  readonly titleClass: string;
  readonly badgeClass: string;
};

const MAGI_PROVIDERS: ReadonlyArray<MagiProviderSlot> = [
  {
    driver: "codex",
    label: "Codex",
    shortCode: "CX",
    cardClass:
      "border-sky-300/90 bg-sky-50/90 dark:border-[#74baff]/60 dark:bg-[#102a48]",
    titleClass: "text-sky-900 dark:text-[#8bc6ff]",
    badgeClass:
      "border-sky-400 bg-sky-100 text-sky-900 dark:border-[#74baff] dark:bg-[#102a48] dark:text-[#8bc6ff]",
  },
  {
    driver: "claudeAgent",
    label: "Claude",
    shortCode: "CL",
    cardClass:
      "border-orange-300/90 bg-orange-50/90 dark:border-[#f45c42]/60 dark:bg-[#3c1515]",
    titleClass: "text-orange-900 dark:text-[#ffb27a]",
    badgeClass:
      "border-orange-400 bg-orange-100 text-orange-900 dark:border-[#f45c42] dark:bg-[#3c1515] dark:text-[#ffb27a]",
  },
  {
    driver: "antigravity",
    label: "Antigravity",
    shortCode: "AG",
    cardClass:
      "border-violet-300/90 bg-violet-50/90 dark:border-[#b493ff]/60 dark:bg-[#2b1b48]",
    titleClass: "text-violet-900 dark:text-[#bdf18c]",
    badgeClass:
      "border-violet-400 bg-violet-100 text-violet-900 dark:border-[#b493ff] dark:bg-[#2b1b48] dark:text-[#bdf18c]",
  },
];

function countdownText(resetsAtIso: string | undefined, nowMs: number): string {
  if (!resetsAtIso) return "";
  const resetMs = Date.parse(resetsAtIso);
  if (!Number.isFinite(resetMs)) return "";
  const diffSec = Math.floor((resetMs - nowMs) / 1000);
  if (diffSec <= 0) return "";
  const totalMinutes = Math.ceil(diffSec / 60);
  if (totalMinutes >= 1440) {
    const days = Math.floor(totalMinutes / 1440);
    const hours = Math.floor((totalMinutes % 1440) / 60);
    return hours > 0 ? `あと${days}日${hours}時間` : `あと${days}日`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours > 0 && mins > 0) return `あと${hours}時間${mins}分`;
  if (hours > 0) return `あと${hours}時間`;
  return `あと${mins}分`;
}

function levelClasses(remaining: number): string {
  if (remaining <= 15) return "text-red-700 dark:text-[#f4a2a2]";
  if (remaining <= 30) return "text-amber-700 dark:text-[#f2c477]";
  return "text-emerald-700 dark:text-[#82d7a8]";
}

function shortWindowLabel(window: ServerProviderUsageWindow): string {
  if (window.label) return window.label;
  if (window.kind === "weekly") return "週間";
  if (window.kind === "monthly") return "月間";
  if (window.kind === "session") return "セッション";
  return window.id;
}

function QuotaRing({
  window,
  nowMs,
  compact,
}: {
  readonly window: ServerProviderUsageWindow;
  readonly nowMs: number;
  readonly compact: boolean;
}) {
  const remaining = Math.max(0, Math.min(100, Math.round(100 - window.usedPercent)));
  const colorClass = levelClasses(remaining);
  const offset = RING_CIRCUMFERENCE * (1 - remaining / 100);
  const countdown = countdownText(window.resetsAt, nowMs);
  const label = shortWindowLabel(window);
  const title = `${label}: 残り ${remaining}%${countdown ? `（${countdown}）` : ""}`;

  if (compact) {
    return (
      <span
        className={`inline-flex items-center gap-1.5 text-[11px] tabular-nums ${colorClass}`}
        title={title}
      >
        <svg viewBox="0 0 34 34" width="18" height="18" aria-hidden="true" className="shrink-0">
          <circle
            cx="17"
            cy="17"
            r={RING_RADIUS}
            fill="none"
            className="stroke-slate-300 dark:stroke-[#303a4c]"
            strokeWidth="4.5"
          />
          <circle
            cx="17"
            cy="17"
            r={RING_RADIUS}
            fill="none"
            stroke="currentColor"
            strokeWidth="4.5"
            strokeLinecap="round"
            strokeDasharray={RING_CIRCUMFERENCE}
            strokeDashoffset={offset}
            transform="rotate(-90 17 17)"
          />
        </svg>
        <span className="font-mono font-bold">{remaining}%</span>
        {countdown ? (
          <span className="text-[10.5px] font-medium text-slate-600 dark:text-[#cbd5e1]">
            {countdown.replace(/^あと/, "")}
          </span>
        ) : null}
      </span>
    );
  }

  return (
    <div className={`inline-flex min-w-0 items-center gap-2 ${colorClass}`} title={title}>
      <svg viewBox="0 0 34 34" width="26" height="26" aria-hidden="true" className="shrink-0">
        <circle
          cx="17"
          cy="17"
          r={RING_RADIUS}
          fill="none"
          className="stroke-slate-300 dark:stroke-[#303a4c]"
          strokeWidth="3.5"
        />
        <circle
          cx="17"
          cy="17"
          r={RING_RADIUS}
          fill="none"
          stroke="currentColor"
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeDasharray={RING_CIRCUMFERENCE}
          strokeDashoffset={offset}
          transform="rotate(-90 17 17)"
        />
      </svg>
      <div className="grid min-w-0 leading-tight">
        <div className="flex flex-wrap items-baseline gap-x-1.5 tabular-nums">
          <span className="font-mono text-[11.5px] font-bold">残り {remaining}%</span>
          {countdown ? (
            <span className="truncate text-[10.5px] font-medium text-slate-700 dark:text-[#cbd5e1]">
              {countdown}
            </span>
          ) : null}
        </div>
        <span className="truncate text-[10.5px] font-medium text-slate-600 dark:text-[#a4afc1]">
          {label}
        </span>
      </div>
    </div>
  );
}

function providerStatusText(provider: ServerProvider | undefined): string {
  if (!provider) return "未構成";
  if (!provider.enabled) return "無効";
  if (provider.status === "ready") return "接続済";
  if (provider.status === "warning") return provider.message ?? "要確認";
  if (provider.status === "error") {
    const msg = provider.message ?? "";
    if (/sign in|login|auth/i.test(msg)) return "要ログイン";
    if (/not found|missing|install/i.test(msg)) return "CLI未検出";
    return "要設定";
  }
  return "確認中…";
}

export function MagiQuotaStrip() {
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [compact, setCompact] = useState(() => {
    try {
      return window.localStorage.getItem(COMPACT_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const toggleCompact = () => {
    const next = !compact;
    setCompact(next);
    try {
      window.localStorage.setItem(COMPACT_STORAGE_KEY, next ? "1" : "0");
    } catch {}
  };

  const providers: ReadonlyArray<ServerProvider> =
    [...presentations.values()].find((p) => p.serverConfig !== null)?.serverConfig?.providers ?? [];

  const byDriver = new Map<string, ServerProvider>();
  for (const p of providers) {
    if (!byDriver.has(p.driver)) {
      byDriver.set(p.driver, p);
    }
  }

  return (
    <div
      data-magi-quota-strip=""
      className="relative z-20 shrink-0 border-b border-border bg-sidebar/95 py-1.5 pl-4 pr-36 backdrop-blur-xs"
    >
      <div
        className={
          compact
            ? "flex flex-nowrap items-center gap-x-5 gap-y-1 overflow-x-auto pr-8"
            : "grid grid-cols-1 gap-2 pr-8 sm:grid-cols-3"
        }
      >
        {MAGI_PROVIDERS.map((slot) => {
          const provider = byDriver.get(slot.driver);
          const windows = provider?.usageLimits?.windows ?? [];
          const visibleWindows = windows.slice(0, 2);

          if (compact) {
            return (
              <div key={slot.driver} className="inline-flex shrink-0 items-center gap-2 text-xs">
                <Link
                  to="/settings"
                  className={`inline-grid size-5 place-items-center rounded border font-mono text-[9.5px] font-bold tracking-tight ${slot.badgeClass}`}
                  title={`${slot.label} の設定を開く`}
                >
                  {slot.shortCode}
                </Link>
                {visibleWindows.length > 0 ? (
                  <div className="inline-flex items-center gap-2.5">
                    {visibleWindows.map((win) => (
                      <QuotaRing key={win.id} window={win} nowMs={nowMs} compact />
                    ))}
                  </div>
                ) : (
                  <Link
                    to="/settings"
                    className="text-[11px] font-medium text-slate-600 hover:text-slate-900 dark:text-[#a4afc1] dark:hover:text-[#edf0f7]"
                  >
                    {providerStatusText(provider)}
                  </Link>
                )}
              </div>
            );
          }

          return (
            <div
              key={slot.driver}
              className={`flex min-w-0 flex-col gap-1 rounded-lg border px-2.5 py-1.5 ${slot.cardClass}`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className={`text-[11.5px] font-bold tracking-tight ${slot.titleClass}`}>
                  {slot.label}
                </span>
                <Link
                  to="/settings"
                  className="truncate text-[10.5px] font-medium text-slate-600 hover:text-slate-900 dark:text-[#a4afc1] dark:hover:text-[#edf0f7]"
                >
                  {providerStatusText(provider)}
                </Link>
              </div>
              {visibleWindows.length > 0 ? (
                <div className="grid grid-cols-1 gap-1.5 lg:grid-cols-2">
                  {visibleWindows.map((win) => (
                    <QuotaRing key={win.id} window={win} nowMs={nowMs} compact={false} />
                  ))}
                </div>
              ) : (
                <div className="text-[11px] font-medium text-slate-600 dark:text-[#a4afc1]">
                  {providerStatusText(provider)}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <button
        type="button"
        onClick={toggleCompact}
        aria-expanded={!compact}
        aria-label={compact ? "残量表示を展開" : "残量表示を折りたたむ"}
        title={compact ? "展開" : "折りたたむ"}
        className="absolute top-1/2 right-28 grid size-6 -translate-y-1/2 place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        {compact ? <ChevronDownIcon className="size-3.5" /> : <ChevronUpIcon className="size-3.5" />}
      </button>
    </div>
  );
}
