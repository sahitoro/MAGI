/* oxlint-disable t3code/no-untranslated-copy -- MAGI-only screen, written in Japanese. */
import type { ProjectMonitorHistoryEntry } from "@t3tools/contracts";

const WIDTH = 640;
const HEIGHT = 160;
const PAD = 28;

/** Completed and latest total EP after each change. Reasons are listed below the chart. */
export function EffortChart({
  history,
}: {
  readonly history: ReadonlyArray<ProjectMonitorHistoryEntry>;
}) {
  if (history.length === 0) return null;
  const max = Math.max(1, ...history.map((entry) => entry.total));
  const x = (index: number) =>
    history.length === 1 ? WIDTH / 2 : PAD + (index * (WIDTH - 2 * PAD)) / (history.length - 1);
  const y = (value: number) => HEIGHT - PAD - (value / max) * (HEIGHT - 2 * PAD);
  const line = (key: "done" | "total") =>
    history.map((entry, index) => `${x(index)},${y(entry[key])}`).join(" ");
  return (
    <figure className="flex flex-col gap-1">
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        className="h-auto w-full"
        role="img"
        aria-label="EP の推移"
      >
        <line x1={PAD} y1={y(0)} x2={WIDTH - PAD} y2={y(0)} className="stroke-border" />
        <text x={PAD} y={y(max) - 6} className="fill-muted-foreground text-2xs">
          {max} EP
        </text>
        <polyline
          points={line("total")}
          fill="none"
          className="stroke-muted-foreground"
          strokeWidth="2"
          strokeDasharray="5 4"
        />
        <polyline points={line("done")} fill="none" className="stroke-primary" strokeWidth="2.5" />
        {history.map((entry, index) => (
          <g key={`${entry.revision}-${entry.at}`}>
            <circle cx={x(index)} cy={y(entry.total)} r="2.5" className="fill-muted-foreground" />
            <circle cx={x(index)} cy={y(entry.done)} r="3" className="fill-primary">
              <title>{`rev.${entry.revision}: 完了 ${entry.done} / 総 ${entry.total} EP`}</title>
            </circle>
          </g>
        ))}
      </svg>
      <figcaption className="text-xs text-muted-foreground">
        実線: 完了 EP　破線: 最新の総 EP
      </figcaption>
    </figure>
  );
}
