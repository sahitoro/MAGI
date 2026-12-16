import type { EnvironmentId, ServerProvider, ServerProviderUsageWindow } from "@t3tools/contracts";

export type MagiDriver = "codex" | "claudeAgent" | "antigravity";

export interface MagiProviderSlot {
  readonly driver: MagiDriver;
  readonly label: string;
  readonly shortCode: string;
  readonly accentHex: string;
}

export const MAGI_PROVIDERS: ReadonlyArray<MagiProviderSlot> = [
  { driver: "codex", label: "Codex", shortCode: "CX", accentHex: "#72bafa" },
  { driver: "claudeAgent", label: "Claude", shortCode: "CL", accentHex: "#ff936c" },
  { driver: "antigravity", label: "Antigravity", shortCode: "AG", accentHex: "#bd9cff" },
];

export interface EnvironmentProviderItem {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly provider: ServerProvider;
}

export interface MagiQuotaEntry {
  readonly key: string;
  readonly slot: MagiProviderSlot;
  readonly provider: ServerProvider | undefined;
  readonly label: string;
  readonly shortCode: string;
  readonly accentHex: string;
  readonly environmentLabel?: string | undefined;
}

export interface MinimalPresentation {
  readonly entry: { readonly target: { readonly label: string } };
  readonly connection: { readonly phase: string };
  readonly serverConfig: { readonly providers: ReadonlyArray<ServerProvider> } | null;
}

// Use the same host for quota cards, pooled totals and refresh requests.
export function quotaPresentations<T extends MinimalPresentation>(
  hosts: ReadonlyMap<EnvironmentId, T>,
  id: EnvironmentId | null | undefined,
): ReadonlyMap<EnvironmentId, T> {
  const host = id == null ? undefined : hosts.get(id);
  return id != null && host ? new Map([[id, host]]) : new Map();
}

/**
 * Collects providers across all enabled presentations that have loaded serverConfig,
 * ordering connected environments first so local/active environments appear first.
 */
export function collectPresentationProviders(
  presentations: ReadonlyMap<EnvironmentId, MinimalPresentation>,
): ReadonlyArray<EnvironmentProviderItem> {
  const ordered = [...presentations.entries()].sort(([, left], [, right]) => {
    const leftConnected = left.connection.phase === "connected" ? 0 : 1;
    const rightConnected = right.connection.phase === "connected" ? 0 : 1;
    return leftConnected - rightConnected;
  });

  const items: EnvironmentProviderItem[] = [];
  for (const [environmentId, presentation] of ordered) {
    if (presentation.serverConfig === null) continue;
    const environmentLabel = presentation.entry.target.label;
    for (const provider of presentation.serverConfig.providers) {
      items.push({ environmentId, environmentLabel, provider });
    }
  }
  // Linked hosts advertise installed launchers even before a Google account is set up.
  // Keep setup diagnostics when no account is available, and retain transient failures.
  const hasAccount = ({ provider }: EnvironmentProviderItem) =>
    provider.driver === "antigravity" &&
    provider.enabled &&
    ((provider.usageLimits?.windows.length ?? 0) > 0 ||
      (provider.auth.status === "authenticated" &&
        provider.usageLimits?.unavailable?.reason !== "unsupported"));
  return items.some(hasAccount)
    ? items.filter((item) => item.provider.driver !== "antigravity" || hasAccount(item))
    : items;
}

/**
 * Builds the ordered list of quota cards/badges for the MAGI quota strip.
 * Keeps every enabled instance of Codex / Claude / Antigravity instead of collapsing
 * multiple instances of the same driver into one slot.
 */
export function resolveMagiQuotaEntries(
  items: ReadonlyArray<EnvironmentProviderItem>,
): ReadonlyArray<MagiQuotaEntry> {
  const distinctEnvironments = new Set(items.map((item) => item.environmentId));
  const showEnvironment = distinctEnvironments.size > 1;
  const entries: MagiQuotaEntry[] = [];

  for (const slot of MAGI_PROVIDERS) {
    const matching = items.filter((item) => item.provider.driver === slot.driver);
    if (matching.length === 0) {
      entries.push({
        key: slot.driver,
        slot,
        provider: undefined,
        label: slot.label,
        shortCode: slot.shortCode,
        accentHex: slot.accentHex,
      });
      continue;
    }

    const enabled = matching.filter((item) => item.provider.enabled);
    const active = enabled.length > 0 ? enabled : [matching[0]!];
    // Provider snapshots can arrive in a different order after a refresh.
    const rank = ({ provider }: EnvironmentProviderItem) =>
      provider.instanceId === "antigravity" ? 1 :
        Number(/^agy_([1-9]\d*)$/.exec(provider.instanceId)?.[1] ?? Infinity);
    if (slot.driver === "antigravity") {
      active.sort((a, b) => rank(a) - rank(b) ||
        a.provider.instanceId.localeCompare(b.provider.instanceId));
    }
    const isMulti = active.length > 1;

    const baseNameCounts = new Map<string, number>();
    for (const item of active) {
      const name = item.provider.displayName?.trim() || slot.label;
      baseNameCounts.set(name, (baseNameCounts.get(name) ?? 0) + 1);
    }

    const assigned = new Set<number>();
    active.forEach((item, index) => {
      const { provider, environmentId, environmentLabel } = item;
      const baseName = provider.displayName?.trim() || slot.label;
      const duplicateName = (baseNameCounts.get(baseName) ?? 0) > 1;
      let label = baseName;
      if (duplicateName) {
        label = `${baseName} (${provider.instanceId})`;
      }
      if (showEnvironment) {
        label = `${label} · ${environmentLabel}`;
      }
      let number = index + 1;
      if (slot.driver === "antigravity") {
        if (Number.isSafeInteger(rank(item))) number = rank(item);
        while (assigned.has(number)) number++;
        assigned.add(number);
      }
      const shortCode = isMulti || number > 1 ? `${slot.shortCode}${number}` : slot.shortCode;
      const accentHex = provider.accentColor?.trim() || slot.accentHex;
      entries.push({
        key: `${environmentId}:${provider.instanceId}`,
        slot,
        provider,
        label,
        shortCode,
        accentHex,
        ...(showEnvironment ? { environmentLabel } : {}),
      });
    });
  }

  return entries;
}

export function selectStripWindows(
  driver: MagiDriver,
  windows: ReadonlyArray<ServerProviderUsageWindow>,
): ReadonlyArray<ServerProviderUsageWindow> {
  if (windows.length === 0) return [];
  const pool =
    driver === "antigravity"
      ? (() => {
          const geminiWindows = windows.filter(
            (w) => /gemini/i.test(w.label ?? "") || /gemini/i.test(w.id),
          );
          return geminiWindows.length > 0 ? geminiWindows : windows;
        })()
      : windows;

  const sessionWin = pool.find((w) => w.kind === "session");
  const weeklyWin = pool.find((w) => w.kind === "weekly");
  const picked = [sessionWin, weeklyWin].filter(
    (w): w is ServerProviderUsageWindow => w !== undefined,
  );
  return picked.length > 0 ? picked : pool.slice(0, 2);
}

export function shortWindowLabel(window: ServerProviderUsageWindow): string {
  if (window.kind === "session") return "5Hours";
  if (window.kind === "weekly") return "Weekly";
  if (window.kind === "monthly") return "Monthly";
  if (window.label) return window.label;
  return window.id;
}

export function detailWindowLabel(
  window: ServerProviderUsageWindow,
  allWindows: ReadonlyArray<ServerProviderUsageWindow>,
): string {
  const duplicateKind = allWindows.filter((candidate) => candidate.kind === window.kind).length > 1;
  if (duplicateKind && window.label?.trim()) {
    return window.label.trim();
  }
  return shortWindowLabel(window);
}

/**
 * Returns true if a MAGI provider instance should trigger an automatic usage-limits refresh
 * (installed, enabled, not unauthenticated, and missing limits or previously probeFailed).
 */
export function providerNeedsLimitsRefresh(provider: ServerProvider): boolean {
  if (!provider.enabled || !provider.installed) return false;
  if (provider.auth.status === "unauthenticated") return false;
  if (
    provider.driver !== "codex" &&
    provider.driver !== "claudeAgent" &&
    provider.driver !== "antigravity"
  ) {
    return false;
  }
  if (provider.status !== "ready" && provider.auth.status !== "authenticated") {
    return false;
  }
  if (!provider.usageLimits) return true;
  return provider.usageLimits.unavailable?.reason === "probeFailed";
}

export function providerStatusText(
  provider: ServerProvider | undefined,
  options?: { readonly refreshing?: boolean },
): string {
  if (!provider) return "未構成";
  if (!provider.enabled) return "無効";
  if (provider.status === "ready") {
    if (options?.refreshing && !(provider.usageLimits?.windows.length)) {
      return "取得中…";
    }
    const unavailable = provider.usageLimits?.unavailable;
    if (unavailable?.reason === "probeFailed") return "取得失敗";
    if (unavailable?.reason === "unsupported") return "利用枠なし";
    return "接続済";
  }
  if (provider.status === "warning") return provider.message ?? "要確認";
  if (provider.status === "error") {
    const msg = provider.message ?? "";
    if (/sign in|login|auth/i.test(msg)) return "要ログイン";
    if (/not found|missing|install/i.test(msg)) return "CLI未検出";
    return "要設定";
  }
  return "確認中…";
}

export function pooledDriverRemainingPercents(
  providers: ReadonlyArray<ServerProvider>,
  driver: MagiDriver,
  nowMs: number,
): readonly [number | null, number | null] {
  const enabled = providers.filter((p) => p.driver === driver && p.enabled);
  const targets = enabled.length > 0 ? enabled : providers.filter((p) => p.driver === driver);
  const sessionValues: number[] = [];
  const weeklyValues: number[] = [];

  for (const provider of targets) {
    const windows = provider.usageLimits?.windows ?? [];
    if (windows.length === 0) continue;
    const picked = selectStripWindows(driver, windows);
    const primary =
      picked.find((w) => w.kind === "session") ?? picked.find((w) => w.kind !== "weekly");
    const candidate = picked.find((w) => w.kind === "weekly") ?? picked[1];
    const secondary = candidate === primary ? undefined : candidate;
    const calc = (win: ServerProviderUsageWindow | undefined): number | null => {
      if (!win) return null;
      if (win.resetsAt && Date.parse(win.resetsAt) <= nowMs) return null;
      return Math.max(0, Math.min(100, Math.round(100 - win.usedPercent)));
    };
    const pVal = calc(primary);
    const sVal = calc(secondary);
    if (pVal !== null) sessionValues.push(pVal);
    if (sVal !== null) weeklyValues.push(sVal);
  }

  const avg = (values: ReadonlyArray<number>): number | null =>
    values.length === 0 ? null : Math.round(values.reduce((sum, v) => sum + v, 0) / values.length);

  return [avg(sessionValues), avg(weeklyValues)];
}
