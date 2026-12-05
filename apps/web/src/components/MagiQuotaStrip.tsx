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
  readonly color: string;
  readonly border: string;
  readonly surface: string;
};

const MAGI_PROVIDERS: ReadonlyArray<MagiProviderSlot> = [
  {
    driver: "codex",
    label: "Codex",
    shortCode: "CX",
    color: "#8bc6ff",
    border: "#74baff",
    surface: "#102a48",
  },
  {
    driver: "claudeAgent",
    label: "Claude",
    shortCode: "CL",
    color: "#ffb27a",
    border: "#f45c42",
    surface: "#3c1515",
  },
  {
    driver: "antigravity",
    label: "Antigravity",
    shortCode: "AG",
    color: "#bdf18c",
    border: "#b493ff",
    surface: "#2b1b48",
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

function levelColor(remaining: number | null): string {
  if (remaining === null) return "var(--muted-foreground)";
  if (remaining <= 15) return "#f4a2a2";
  if (remaining <= 30) return "#f2c477";
  return "#82d7a8";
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
  const color = levelColor(remaining);
  const offset = RING_CIRCUMFERENCE * (1 - remaining / 100);
  const countdown = countdownText(window.resetsAt, nowMs);
  const label = shortWindowLabel(window);
  const title = `${label}: 残り ${remaining}%${countdown ? `（${countdown}）` : ""}`;

  if (compact) {
    return (
      <span
        className="inline-flex items-center gap-1.5 text-[11px] tabular-nums"
        title={title}
        style={{ color }}
      >
        <svg viewBox="0 0 34 34" width="18" height="18" aria-hidden="true" className="shrink-0">
          <circle cx="17" cy="17" r={RING_RADIUS} fill="none" stroke="var(--border)" strokeWidth="4.5" />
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
        <span className="font-mono font-semibold">{remaining}%</span>
        {countdown ? (
          <span className="text-[10.5px] text-muted-foreground">{countdown.replace(/^あと/, "")}</span>
        ) : null}
      </span>
    );
  }

  return (
    <div className="inline-flex min-w-0 items-center gap-2" title={title} style={{ color }}>
      <svg viewBox="0 0 34 34" width="26" height="26" aria-hidden="true" className="shrink-0">
        <circle cx="17" cy="17" r={RING_RADIUS} fill="none" stroke="var(--border)" strokeWidth="3.5" />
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
        <div className="flex items-baseline gap-1.5 tabular-nums">
          <span className="font-mono text-[11.5px] font-semibold">残り {remaining}%</span>
          {countdown ? (
            <span className="truncate text-[10.5px] text-muted-foreground">{countdown}</span>
          ) : null}
        </div>
        <span className="truncate text-[10.5px] text-muted-foreground">{label}</span>
      </div>
    </div>
  );
}

function providerStatusText(provider: ServerProvider | undefined): string {
  if (!provider) return "未構成";
  if (!provider.enabled) return "無効";
  if (provider.status === "ready") return "接続済み（枠情報なし）";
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

  // Pick the primary environment's providers (or first available environment)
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
      className="relative z-20 shrink-0 border-b border-border bg-sidebar/95 px-4 py-1.5 backdrop-blur-xs"
    >
      <div
        className={
          compact
            ? "flex flex-nowrap items-center gap-x-5 gap-y-1 overflow-x-auto pr-7"
            : "grid grid-cols-1 gap-2 pr-7 sm:grid-cols-3"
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
                  className="inline-grid size-5 place-items-center rounded text-[9.5px] font-bold font-mono tracking-tight"
                  style={{
                    color: slot.color,
                    border: `1px solid ${slot.border}`,
                    backgroundColor: slot.surface,
                  }}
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
                    className="text-[11px] text-muted-foreground hover:text-foreground"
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
              className="flex min-w-0 flex-col gap-1 rounded-lg px-2.5 py-1.5"
              style={{
                border: `1px solid color-mix(in srgb, ${slot.border} 55%, var(--border))`,
                backgroundColor: `color-mix(in srgb, ${slot.surface} 65%, var(--card))`,
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11.5px] font-semibold tracking-tight" style={{ color: slot.color }}>
                  {slot.label}
                </span>
                <Link
                  to="/settings"
                  className="truncate text-[10.5px] text-muted-foreground hover:text-foreground"
                >
                  {provider?.status === "ready" ? "接続済" : providerStatusText(provider)}
                </Link>
              </div>
              {visibleWindows.length > 0 ? (
                <div className="grid grid-cols-1 gap-1.5 lg:grid-cols-2">
                  {visibleWindows.map((win) => (
                    <QuotaRing key={win.id} window={win} nowMs={nowMs} compact={false} />
                  ))}
                </div>
              ) : (
                <div className="text-[11px] text-muted-foreground">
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
        className="absolute top-1/2 right-2 grid size-6 -translate-y-1/2 place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        {compact ? <ChevronDownIcon className="size-3.5" /> : <ChevronUpIcon className="size-3.5" />}
      </button>
    </div>
  );
}
