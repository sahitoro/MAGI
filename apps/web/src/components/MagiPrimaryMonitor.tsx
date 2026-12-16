import type { ServerProvider } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { XIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { type MagiDriver, pooledDriverRemainingPercents, selectStripWindows } from "./MagiQuotaStrip.logic";
import "./magiPrimaryMonitor.css";

interface WireData {
  readonly lines: ReadonlyArray<{ readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number }>;
  readonly points: ReadonlyArray<{ readonly cx: number; readonly cy: number; readonly r: number }>;
}

function buildWireframe(): WireData {
  const lines: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
  const points: Array<{ cx: number; cy: number; r: number }> = [];

  function lattice(
    cols: number,
    rows: number,
    project: (u: number, v: number) => [number, number],
    tri = true,
  ) {
    const pts = Array.from({ length: rows + 1 }, (_, r) =>
      Array.from({ length: cols + 1 }, (_, c) => project(c / cols, r / rows)),
    );
    for (let r = 0; r <= rows; r++) {
      for (let c = 0; c <= cols; c++) {
        const current = pts[r]?.[c];
        if (!current) continue;
        const [x, y] = current;
        const steps: Array<[number, number]> = [
          [0, 1],
          [1, 0],
          ...(tri ? [[1, (r + c) % 2 ? 1 : -1] as [number, number]] : []),
        ];
        for (const [dr, dc] of steps) {
          const q = pts[r + dr]?.[c + dc];
          if (q) lines.push({ x1: x, y1: y, x2: q[0], y2: q[1] });
        }
        points.push({ cx: x, cy: y, r: (r + c) % 4 === 0 ? 2 : 1.2 });
      }
    }
  }

  lattice(11, 9, (u, v) => [24 + u * 373 + v * 88, 110 + v * 355 + Math.sin(u * Math.PI) * 30]);
  lattice(11, 9, (u, v) => [1136 - u * 373 - v * 88, 110 + v * 355 + Math.sin(u * Math.PI) * 30]);
  lattice(22, 7, (u, v) => [580 + (u - 0.5) * (460 + v * 680), 390 + v * 255]);
  return { lines, points };
}

const SQRT3 = Math.sqrt(3);
const THREE_HOURS_MS = 3 * 60 * 60 * 1000;

function regularHexPoints(r: number): string {
  const halfH = (r * SQRT3) / 2;
  const pts: ReadonlyArray<readonly [number, number]> = [
    [-r, 0],
    [-r / 2, -halfH],
    [r / 2, -halfH],
    [r, 0],
    [r / 2, halfH],
    [-r / 2, halfH],
  ];
  return pts.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(" ");
}

function hexBannerPoints(flatHalfW: number, halfH: number): string {
  const tipX = flatHalfW + halfH / SQRT3;
  const pts: ReadonlyArray<readonly [number, number]> = [
    [-tipX, 0],
    [-flatHalfW, -halfH],
    [flatHalfW, -halfH],
    [tipX, 0],
    [flatHalfW, halfH],
    [-flatHalfW, halfH],
  ];
  return pts.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(" ");
}

const HEX_R = 88;
const HEX_H = (HEX_R * SQRT3) / 2;
const HEX_GAP = 10;
const HEX_DIST = 2 * HEX_H + HEX_GAP;
const STEP_X = (HEX_DIST * SQRT3) / 2;
const STEP_Y = HEX_DIST / 2;
const RUN_Y = 104;

const BANNER_HALF_H = HEX_H;
const BANNER_FLAT_HALF_W = 2 * HEX_R + (SQRT3 / 2) * HEX_GAP;
const BANNER_Y = RUN_Y + STEP_Y + HEX_H + HEX_GAP + BANNER_HALF_H;

const HEX_OUTER = regularHexPoints(HEX_R);
const HEX_INNER = regularHexPoints(80);
const BANNER_OUTER = hexBannerPoints(BANNER_FLAT_HALF_W, BANNER_HALF_H);
const BANNER_INNER = hexBannerPoints(BANNER_FLAT_HALF_W - 8 / SQRT3, BANNER_HALF_H - 8);

const PROVIDER_CARDS: ReadonlyArray<{
  readonly driver: "codex" | "claudeAgent" | "antigravity";
  readonly name: string;
  readonly x: number;
}> = [
  { driver: "codex", name: "Codex", x: 220 },
  { driver: "claudeAgent", name: "Claude Code", x: 580 },
  { driver: "antigravity", name: "Antigravity", x: 940 },
];

type MonitorFilter = "queued" | "running" | "completed" | "failed" | null;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function parseMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function singleInstanceRemaining(
  provider: ServerProvider,
  nowMs: number,
): readonly [number | null, number | null] {
  const driver: MagiDriver =
    provider.driver === "codex"
      ? "codex"
      : provider.driver === "claudeAgent"
        ? "claudeAgent"
        : "antigravity";
  const windows = provider.usageLimits?.windows ?? [];
  const picked = selectStripWindows(driver, windows);
  const primary =
    picked.find((w) => w.kind === "session") ?? picked.find((w) => w.kind !== "weekly");
  const candidate = picked.find((w) => w.kind === "weekly") ?? picked[1];
  const secondary = candidate === primary ? undefined : candidate;
  const calc = (win: typeof primary): number | null => {
    if (!win) return null;
    if (win.resetsAt && Date.parse(win.resetsAt) <= nowMs) return null;
    return Math.max(0, Math.min(100, Math.round(100 - win.usedPercent)));
  };
  return [calc(primary), calc(secondary)];
}

export function MagiPrimaryMonitor({
  providers,
  threads,
  nowMs,
  onClose,
  onSelectThread,
  onOpenSettings,
  onOpenUsage,
}: {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly nowMs: number;
  readonly onClose: () => void;
  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;
  readonly onOpenSettings: () => void;
  readonly onOpenUsage: () => void;
}) {
  const wire = useMemo(buildWireframe, []);
  const [selectedFilter, setSelectedFilter] = useState<MonitorFilter>(null);
  const [clock, setClock] = useState(() =>
    new Date().toLocaleTimeString("ja-JP", { timeZone: "Asia/Tokyo", hour12: false }),
  );

  useEffect(() => {
    const id = window.setInterval(() => {
      setClock(new Date().toLocaleTimeString("ja-JP", { timeZone: "Asia/Tokyo", hour12: false }));
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  const byDriver = useMemo(() => {
    const map = new Map<string, ServerProvider[]>();
    for (const p of providers) {
      const list = map.get(p.driver);
      if (list) list.push(p);
      else map.set(p.driver, [p]);
    }
    return map;
  }, [providers]);

  const multiInstanceDrivers = useMemo(
    () =>
      PROVIDER_CARDS.flatMap((card) => {
        const enabled = (byDriver.get(card.driver) ?? []).filter((p) => p.enabled);
        return enabled.length > 1 ? [{ card, instances: enabled }] : [];
      }),
    [byDriver],
  );

  const buckets = useMemo(() => {
    const queued: EnvironmentThreadShell[] = [];
    const running: EnvironmentThreadShell[] = [];
    const completed: EnvironmentThreadShell[] = [];
    const failed: EnvironmentThreadShell[] = [];

    for (const thread of threads) {
      const status = thread.runtime?.status ?? thread.latestRun?.status ?? "idle";
      if (status === "queued" || status === "waiting" || thread.hasPendingApprovals || thread.hasPendingUserInput) {
        queued.push(thread);
        continue;
      }
      if (status === "preparing" || status === "starting" || status === "running") {
        running.push(thread);
        continue;
      }
      const completedAtMs = parseMs(
        thread.latestRun?.completedAt ?? thread.runtime?.updatedAt ?? thread.updatedAt,
      );
      const withinThreeHours = completedAtMs === null || nowMs - completedAtMs <= THREE_HOURS_MS;
      if (!withinThreeHours) continue;
      if (status === "completed") completed.push(thread);
      else if (status === "failed") failed.push(thread);
    }

    return { queued, running, completed, failed };
  }, [threads, nowMs]);

  const totalCli = PROVIDER_CARDS.length;
  const connectedCli = PROVIDER_CARDS.filter((card) =>
    (byDriver.get(card.driver) ?? []).some((p) => p.enabled && p.status === "ready"),
  ).length;

  const banner =
    buckets.failed.length > 0
      ? { side: "警戒", title: "異常検知・要確認", sub: "ALERT / FAILED THREAD DETECTED", footer: "STATUS : ALERT" }
      : buckets.running.length > 0
        ? { side: "稼働", title: "第一種戦闘配置", sub: "FIRST BATTLE CONFIGURATION", footer: "STATUS : ACTIVE" }
        : buckets.queued.length > 0
          ? { side: "待機", title: "第一種戦闘配置", sub: "FIRST BATTLE CONFIGURATION", footer: "STATUS : QUEUED" }
          : { side: "警戒", title: "第一種戦闘配置", sub: "FIRST BATTLE CONFIGURATION", footer: "STATUS : READY" };

  const hexNodes: ReadonlyArray<{
    readonly id: string;
    readonly x: number;
    readonly y: number;
    readonly label: string;
    readonly num: string;
    readonly sub: string;
    readonly filter?: Exclude<MonitorFilter, null>;
  }> = [
    {
      id: "cli",
      x: 580 - 2 * STEP_X,
      y: RUN_Y + 2 * STEP_Y,
      label: "CLI",
      num: `${connectedCli}/${totalCli}`,
      sub: connectedCli > 0 ? "CONNECTED" : "CHECKING",
    },
    {
      id: "wait",
      x: 580 - STEP_X,
      y: RUN_Y + STEP_Y,
      label: "待機中",
      num: pad2(buckets.queued.length),
      sub: "QUEUED",
      filter: "queued",
    },
    {
      id: "run",
      x: 580,
      y: RUN_Y,
      label: "実行中",
      num: pad2(buckets.running.length),
      sub: "RUNNING",
      filter: "running",
    },
    {
      id: "done",
      x: 580 + STEP_X,
      y: RUN_Y + STEP_Y,
      label: "完了",
      num: pad2(buckets.completed.length),
      sub: "COMPLETED",
      filter: "completed",
    },
    {
      id: "fail",
      x: 580 + 2 * STEP_X,
      y: RUN_Y + 2 * STEP_Y,
      label: "失敗",
      num: pad2(buckets.failed.length),
      sub: "FAILED",
      filter: "failed",
    },
  ];

  const selectedThreads =
    selectedFilter === "queued"
      ? buckets.queued
      : selectedFilter === "running"
        ? buckets.running
        : selectedFilter === "completed"
          ? buckets.completed
          : selectedFilter === "failed"
            ? buckets.failed
            : [];

  return (
    <section className="pm-root" aria-label="主モニター">
      <header className="pm-header">
        <div>
          <h1>
            主モニター <small>PRIMARY MONITOR</small>
          </h1>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="主モニターを閉じる"
          className="rounded-[3px] border border-[#713026] bg-[#1a100d] p-1.5 text-[#c4aa96] hover:border-[#f0b16c] hover:text-[#f4e7d7]"
        >
          <XIcon className="size-4" />
        </button>
      </header>

      <div className="pm-screen">
        <svg viewBox="0 0 1160 710" xmlns="http://www.w3.org/2000/svg" aria-label="主モニター 六角形のジョブ状態とCLI利用量">
          <defs>
            <pattern id="pmHazard" width="12" height="12" patternUnits="userSpaceOnUse" patternTransform="rotate(40)">
              <rect width="5" height="12" fill="#e59d41" />
            </pattern>
            <linearGradient id="pmFade" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="white" stopOpacity=".05" />
              <stop offset=".36" stopColor="white" stopOpacity=".9" />
              <stop offset="1" stopColor="white" stopOpacity=".25" />
            </linearGradient>
            <mask id="pmWireFade">
              <rect width="1160" height="700" fill="url(#pmFade)" />
            </mask>
          </defs>

          <g mask="url(#pmWireFade)">
            {wire.lines.map((l, i) => (
              <line key={`l-${i}`} x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} className="pm-wire" />
            ))}
            {wire.points.map((p, i) => (
              <circle key={`p-${i}`} cx={p.cx} cy={p.cy} r={p.r} className="pm-wirepoint" />
            ))}
          </g>

          <g fill="none" stroke="#713025" strokeWidth="1">
            <path d="M30 95V42H86M1074 42H1130V95M30 598V658H86M1074 658H1130V598" />
            <path d="M30 113V155M1130 113V155M30 540V580M1130 540V580" />
          </g>
          <g className="pm-mono" fill="#a6513a" fontSize="11" letterSpacing="1.4">
            <text x="48" y="66">SYSTEM : MAGI v3</text>
            <text x="48" y="82">DISPLAY: PRIMARY</text>
            <text x="1112" y="66" textAnchor="end">{clock}</text>
            <text x="1112" y="82" textAnchor="end">LINK   : {pad2(connectedCli)} / {pad2(totalCli)}</text>
          </g>

          <g>
            {hexNodes.map((node) => {
              const isSelected = node.filter !== undefined && selectedFilter === node.filter;
              const activate = () => {
                if (node.filter) {
                  setSelectedFilter((prev) => (prev === node.filter ? null : node.filter!));
                } else {
                  onOpenSettings();
                }
              };
              return (
                <g
                  key={node.id}
                  transform={`translate(${node.x} ${node.y})`}
                  className={`pm-hex ${node.id}${isSelected ? " selected" : ""}`}
                  role="button"
                  tabIndex={0}
                  aria-label={`${node.label}: ${node.num}`}
                  onClick={activate}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      activate();
                    }
                  }}
                >
                  <polygon points={HEX_OUTER} className="outer" />
                  <polygon points={HEX_INNER} className="inner" />
                  <path d="M-8 -56L0 -68L8 -56Z M-8 56L0 68L8 56Z" className="mark" />
                  <text
                    x="0"
                    y="-19"
                    textAnchor="middle"
                    className={node.id === "cli" ? "pm-mono label" : "pm-jp label"}
                  >
                    {node.label}
                  </text>
                  <text x="0" y="23" textAnchor="middle" className="pm-mono number">
                    {node.num}
                  </text>
                  <text x="0" y="40" textAnchor="middle" className="pm-mono sub">
                    {node.sub}
                  </text>
                </g>
              );
            })}
          </g>

          <g className="pm-banner" transform={`translate(580 ${BANNER_Y.toFixed(2)})`}>
            <polygon className="outer" points={BANNER_OUTER} />
            <polygon className="inner" points={BANNER_INNER} />
            <rect className="stripe" x="-176" y="-42" width="44" height="9" />
            <rect className="stripe" x="132" y="-42" width="44" height="9" />
            <rect className="stripe" x="-176" y="33" width="44" height="9" />
            <rect className="stripe" x="132" y="33" width="44" height="9" />
            <text className="pm-jp" x="-154" y="10" fontSize="21" textAnchor="middle" fill="#cf7042">
              {banner.side}
            </text>
            <text className="pm-jp" x="154" y="10" fontSize="21" textAnchor="middle" fill="#cf7042">
              {banner.side}
            </text>
            <text className="pm-jp title" x="0" y="6" textAnchor="middle">
              {banner.title}
            </text>
            <text className="pm-mono sub" x="0" y="34" textAnchor="middle">
              {banner.sub}
            </text>
          </g>

          <g stroke="#ad4830" strokeWidth="1.4" fill="none">
            <path d="M580 424V444H220V462 M580 444V462 M580 444H940V462" />
            <path d="M215 444H225M575 444H585M935 444H945" />
          </g>
          <g fill="#e75a32">
            <circle cx="220" cy="444" r="3" />
            <circle cx="580" cy="444" r="3" />
            <circle cx="940" cy="444" r="3" />
          </g>

          <g>
            {PROVIDER_CARDS.map((card) => {
              const allForDriver = byDriver.get(card.driver) ?? [];
              const enabledForDriver = allForDriver.filter((p) => p.enabled);
              const activeForDriver = enabledForDriver.length > 0 ? enabledForDriver : allForDriver;
              const readyCount = enabledForDriver.filter((p) => p.status === "ready").length;
              const isOnline = readyCount > 0;
              const isDisabled = allForDriver.length > 0 && enabledForDriver.length === 0;
              const isPending =
                !isOnline &&
                !isDisabled &&
                (activeForDriver.length === 0 || activeForDriver.some((p) => p.status === "warning"));
              const countSuffix = enabledForDriver.length > 1 ? ` ×${enabledForDriver.length}` : "";
              const statusText = isOnline
                ? `● CONNECTED${countSuffix}`
                : isDisabled
                  ? "○ DISABLED"
                  : isPending
                    ? `◌ CHECKING${countSuffix}`
                    : `○ DISCONNECTED${countSuffix}`;
              const statusCls = isOnline
                ? "pm-mono status"
                : isPending
                  ? "pm-mono status pending"
                  : "pm-mono status offline";
              const [rem5h, remWk] = pooledDriverRemainingPercents(providers, card.driver, nowMs);
              const rows = [
                { label: "5H  REMAIN", value: rem5h, y: 85 },
                { label: "WEEK REMAIN", value: remWk, y: 124 },
              ];
              return (
                <g
                  key={card.driver}
                  transform={`translate(${card.x} 462)`}
                  className={`pm-provider ${card.driver}`}
                  role="button"
                  tabIndex={0}
                  aria-label={`${card.name} 利用枠状況`}
                  onClick={onOpenUsage}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onOpenUsage();
                    }
                  }}
                >
                  <path d="M-158 0H158L170 12V168L158 180H-158L-170 168V12Z" className="frame" />
                  <path d="M-153 5H153L165 17V163L153 175H-153L-165 163V17Z" className="frame-inner" />
                  <rect x="-148" y="11" width="296" height="7" className="pm-provider-stripe" />
                  <text x="0" y="47" textAnchor="middle" className="brand">
                    {card.name}
                  </text>
                  <text x="0" y="66" textAnchor="middle" className={statusCls}>
                    {statusText}
                  </text>

                  {rows.map((row) => {
                    const filled = row.value !== null ? Math.round(row.value / 4) : 0;
                    const segTone =
                      row.value === null ? "" : row.value <= 15 ? "low" : row.value <= 30 ? "warn" : "";
                    return (
                      <g key={row.label}>
                        <text x="-144" y={row.y} className="pm-mono quota">
                          {row.label}
                        </text>
                        <text x="144" y={row.y} textAnchor="end" className="pm-mono pct">
                          {row.value !== null ? `${row.value}%` : "未取得"}
                        </text>
                        {Array.from({ length: 25 }, (_, k) => (
                          <rect
                            key={k}
                            x={-144 + k * 11.65}
                            y={row.y + 7}
                            width="9.4"
                            height="10"
                            className={`seg ${k < filled ? segTone : "empty"}`}
                          />
                        ))}
                      </g>
                    );
                  })}

                  <rect x="-148" y="160" width="296" height="7" className="pm-provider-stripe" />
                </g>
              );
            })}
          </g>

          <g className="pm-mono" fill="#9c5037" fontSize="11" letterSpacing="1.5">
            <text x="83" y="668">RESOURCE MONITOR / CLI</text>
            <text x="1077" y="668" textAnchor="end">TELEMETRY : LIVE</text>
          </g>
        </svg>
      </div>

      {multiInstanceDrivers.length > 0 ? (
        <div className="mt-3 grid gap-2 border border-[#713026] bg-[#120b09] p-3">
          {multiInstanceDrivers.map(({ card, instances }) => (
            <div key={card.driver} className="grid gap-1.5">
              <div className="font-mono text-[11px] font-bold tracking-[0.08em] text-[#f0b16c] uppercase">
                {card.name} INSTANCES ({instances.length})
              </div>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                {instances.map((instance) => {
                  const [rem5h, remWk] = singleInstanceRemaining(instance, nowMs);
                  return (
                    <button
                      key={instance.instanceId}
                      type="button"
                      onClick={onOpenUsage}
                      className="flex items-center justify-between gap-2 border border-[#713026]/80 bg-[#1a100d] px-2.5 py-1.5 text-left text-xs hover:border-[#f0b16c]"
                    >
                      <span className="min-w-0 truncate font-semibold text-[#f4e7d7]">
                        {instance.displayName?.trim() || instance.instanceId}
                      </span>
                      <span className="shrink-0 font-mono text-[11px] text-[#c4aa96]">
                        5H:{rem5h !== null ? `${rem5h}%` : "—"} / WK:
                        {remWk !== null ? `${remWk}%` : "—"}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {selectedFilter ? (
        <div className="mt-3 border border-[#713026] bg-[#120b09] p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="font-mono text-xs font-bold text-[#f0b16c]">
              FILTER: {selectedFilter.toUpperCase()} ({selectedThreads.length})
            </span>
            <button
              type="button"
              onClick={() => setSelectedFilter(null)}
              className="text-xs text-[#a96951] hover:text-[#eee0cf]"
            >
              閉じる
            </button>
          </div>
          {selectedThreads.length === 0 ? (
            <p className="text-xs text-[#a96951]">該当するスレッドはありません。</p>
          ) : (
            <div className="grid gap-1.5">
              {selectedThreads.map((thread) => (
                <button
                  key={`${thread.environmentId}:${thread.id}`}
                  type="button"
                  onClick={() => onSelectThread(thread)}
                  className="flex w-full items-center justify-between gap-3 border border-[#713026]/80 bg-[#1a100d] px-3 py-1.5 text-left text-xs hover:border-[#f0b16c]"
                >
                  <span className="truncate font-semibold text-[#f4e7d7]">
                    {thread.title || "無題のスレッド"}
                  </span>
                  <span className="shrink-0 font-mono text-[11px] text-[#c4aa96]">
                    {thread.providerInstanceId}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : null}

      <footer className="pm-footer">
        <span>MAGI_SYS / PRIMARY DISPLAY</span>
        <strong>{banner.footer}</strong>
        <span>LOCAL CLI TELEMETRY</span>
      </footer>
    </section>
  );
}
