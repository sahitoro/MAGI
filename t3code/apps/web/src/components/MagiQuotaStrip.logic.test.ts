import { EnvironmentId, ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  collectPresentationProviders,
  quotaPresentations,
  detailWindowLabel,
  pooledDriverRemainingPercents,
  providerNeedsLimitsRefresh,
  providerStatusText,
  resolveMagiQuotaEntries,
  selectStripWindows,
} from "./MagiQuotaStrip.logic";

function makeProvider(
  overrides: Omit<Partial<ServerProvider>, "instanceId" | "driver"> & {
    readonly instanceId: string;
    readonly driver: string;
  },
): ServerProvider {
  const { instanceId, driver, ...rest } = overrides;
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make(driver),
    displayName: instanceId,
    enabled: true,
    installed: true,
    version: "1.5.22",
    status: "ready",
    auth: { status: "authenticated", type: "oauth-personal", label: "Google account" },
    checkedAt: "2026-12-13T13:50:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...rest,
  };
}

const ENV_LOCAL = EnvironmentId.make("env-local");
const ENV_REMOTE = EnvironmentId.make("env-remote");

describe("MagiQuotaStrip.logic", () => {
  it("keeps weekly-only usage out of the session average", () => {
    const provider = makeProvider({
      instanceId: "agy_1",
      driver: "antigravity",
      usageLimits: {
        checkedAt: "2026-12-13T13:50:00.000Z",
        windows: [{ id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 20 }],
      },
    });
    expect(pooledDriverRemainingPercents([provider], "antigravity", Date.now())).toEqual([null, 80]);
  });

  it("keeps exhausted agy_2 on AG2 after reordering or hiding the first account", () => {
    const first = makeProvider({ instanceId: "antigravity", driver: "antigravity" });
    const second = makeProvider({
      instanceId: "agy_2", driver: "antigravity",
      usageLimits: { checkedAt: first.checkedAt, windows: [
        { id: "gemini", kind: "session", label: "Gemini", usedPercent: 100 },
      ] },
    });
    for (const providers of [[second, first], [first, second], [second]]) {
      const cards = resolveMagiQuotaEntries(providers.map(provider => ({
        environmentId: ENV_LOCAL, environmentLabel: "Local", provider,
      })));
      expect(cards.find(card => card.shortCode === "AG2")?.provider).toBe(second);
    }
  });

  it("switches quota and refresh scope without doubling Codex, Claude or AG", () => {
    const providers = ["codex", "claudeAgent", "antigravity", "antigravity"].map(
      (driver, i) => makeProvider({ driver, instanceId: i === 3 ? "agy_2" : driver }),
    );
    const host = (label: string) => ({
      entry: { target: { label } },
      connection: { phase: "connected" },
      serverConfig: { providers },
    });
    const hosts = new Map([[ENV_REMOTE, host("Mac")], [ENV_LOCAL, host("PC")]]);
    for (const id of hosts.keys()) {
      const scoped = quotaPresentations(hosts, id);
      expect([...scoped.keys()]).toEqual([id]);
      const cards = resolveMagiQuotaEntries(collectPresentationProviders(scoped));
      expect(cards.map((card) => card.shortCode)).toEqual(["CX", "CL", "AG1", "AG2"]);
    }
    expect(quotaPresentations(hosts, null).size).toBe(0);
  });

  it("omits two unconfigured launchers while keeping both accounts across linked hosts", () => {
    const ag = makeProvider({ instanceId: "antigravity", driver: "antigravity" });
    const second = makeProvider({ instanceId: "agy_2", driver: "antigravity" });
    const host = (label: string, providers: ServerProvider[]) => ({
      entry: { target: { label } },
      connection: { phase: "connected" },
      serverConfig: { providers },
    });
    const remote = host("Mac", [
      { ...ag, usageLimits: { checkedAt: ag.checkedAt, windows: [], unavailable: { reason: "unsupported" } } },
      { ...second, status: "warning", auth: { status: "unknown" } },
    ]);
    const hosts = new Map([[ENV_REMOTE, remote]]);
    expect(collectPresentationProviders(hosts)).toHaveLength(2);
    hosts.set(ENV_LOCAL, host("PC", [ag, second]));
    const items = collectPresentationProviders(hosts);
    expect(items.map((item) => item.environmentId)).toEqual([ENV_LOCAL, ENV_LOCAL]);
    expect(resolveMagiQuotaEntries(items).filter((entry) => entry.slot.driver === "antigravity")
      .map((entry) => entry.shortCode)).toEqual(["AG1", "AG2"]);
  });

  it("shows every enabled Antigravity instance instead of collapsing to one", () => {
    const ag1 = makeProvider({
      instanceId: "antigravity",
      driver: "antigravity",
      displayName: "Antigravity",
      usageLimits: {
        checkedAt: "2026-12-13T13:50:00.000Z",
        windows: [
          { id: "gemini-5h", kind: "session", label: "Gemini Models · 5-hour", usedPercent: 20 },
          { id: "gemini-weekly", kind: "weekly", label: "Gemini Models · Weekly", usedPercent: 10 },
        ],
      },
    });
    const ag2 = makeProvider({
      instanceId: "agy_2",
      driver: "antigravity",
      displayName: "Antigravity_2",
      accentColor: "#22c55e",
      usageLimits: {
        checkedAt: "2026-12-13T13:50:00.000Z",
        windows: [
          { id: "gemini-5h", kind: "session", label: "Gemini Models · 5-hour", usedPercent: 4 },
          { id: "gemini-weekly", kind: "weekly", label: "Gemini Models · Weekly", usedPercent: 1 },
        ],
      },
    });

    const entries = resolveMagiQuotaEntries([
      { environmentId: ENV_LOCAL, environmentLabel: "Local", provider: ag1 },
      { environmentId: ENV_LOCAL, environmentLabel: "Local", provider: ag2 },
    ]);

    const agEntries = entries.filter((entry) => entry.slot.driver === "antigravity");
    expect(agEntries).toHaveLength(2);
    expect(agEntries[0]).toMatchObject({
      label: "Antigravity",
      shortCode: "AG1",
      provider: ag1,
    });
    expect(agEntries[1]).toMatchObject({
      label: "Antigravity_2",
      shortCode: "AG2",
      accentHex: "#22c55e",
      provider: ag2,
    });
  });

  it("disambiguates multiple instances that share the same displayName", () => {
    const ag1 = makeProvider({
      instanceId: "antigravity",
      driver: "antigravity",
      displayName: "Antigravity",
    });
    const ag2 = makeProvider({
      instanceId: "agy_2",
      driver: "antigravity",
      displayName: "Antigravity",
    });

    const entries = resolveMagiQuotaEntries([
      { environmentId: ENV_LOCAL, environmentLabel: "Local", provider: ag1 },
      { environmentId: ENV_LOCAL, environmentLabel: "Local", provider: ag2 },
    ]);

    const agEntries = entries.filter((entry) => entry.slot.driver === "antigravity");
    expect(agEntries.map((entry) => entry.label)).toEqual([
      "Antigravity (antigravity)",
      "Antigravity (agy_2)",
    ]);
  });

  it("ignores disabled instances when another instance of the same driver is enabled", () => {
    const disabled = makeProvider({
      instanceId: "antigravity",
      driver: "antigravity",
      displayName: "Antigravity",
      enabled: false,
    });
    const enabled = makeProvider({
      instanceId: "agy_2",
      driver: "antigravity",
      displayName: "Antigravity_2",
      enabled: true,
    });

    const entries = resolveMagiQuotaEntries([
      { environmentId: ENV_LOCAL, environmentLabel: "Local", provider: disabled },
      { environmentId: ENV_LOCAL, environmentLabel: "Local", provider: enabled },
    ]);

    const agEntries = entries.filter((entry) => entry.slot.driver === "antigravity");
    expect(agEntries).toHaveLength(1);
    expect(agEntries[0]).toMatchObject({
      label: "Antigravity_2",
      shortCode: "AG2",
      provider: enabled,
    });
  });

  it("collects providers across multiple environments with connected environments first", () => {
    const localAg = makeProvider({ instanceId: "antigravity", driver: "antigravity" });
    const remoteAg = makeProvider({ instanceId: "agy_remote", driver: "antigravity" });

    const presentations = new Map([
      [
        ENV_REMOTE,
        {
          entry: { target: { label: "Remote" } },
          connection: { phase: "disconnected" },
          serverConfig: { providers: [remoteAg] },
        },
      ],
      [
        ENV_LOCAL,
        {
          entry: { target: { label: "Local" } },
          connection: { phase: "connected" },
          serverConfig: { providers: [localAg] },
        },
      ],
    ]);

    const collected = collectPresentationProviders(presentations);
    expect(collected.map((item) => item.provider.instanceId)).toEqual([
      ProviderInstanceId.make("antigravity"),
      ProviderInstanceId.make("agy_remote"),
    ]);
  });

  it("prefers Gemini windows for Antigravity strip summary and preserves full labels in detail modal", () => {
    const windows = [
      { id: "3p-5h", kind: "session" as const, label: "Claude and GPT models · 5-hour", usedPercent: 0 },
      { id: "gemini-5h", kind: "session" as const, label: "Gemini Models · 5-hour", usedPercent: 20 },
      { id: "3p-weekly", kind: "weekly" as const, label: "Claude and GPT models · Weekly", usedPercent: 0 },
      { id: "gemini-weekly", kind: "weekly" as const, label: "Gemini Models · Weekly", usedPercent: 10 },
    ];

    expect(selectStripWindows("antigravity", windows).map((w) => w.id)).toEqual([
      "gemini-5h",
      "gemini-weekly",
    ]);
    expect(detailWindowLabel(windows[0]!, windows)).toBe("Claude and GPT models · 5-hour");
    expect(detailWindowLabel(windows[1]!, windows)).toBe("Gemini Models · 5-hour");
  });

  it("pools remaining percentages across multiple Antigravity instances and skips unavailable ones", () => {
    const failedAg = makeProvider({
      instanceId: "antigravity",
      driver: "antigravity",
      usageLimits: {
        checkedAt: "2026-12-13T13:50:00.000Z",
        windows: [],
        unavailable: { reason: "probeFailed", message: "Could not read Antigravity limits." },
      },
    });
    const okAg = makeProvider({
      instanceId: "agy_2",
      driver: "antigravity",
      usageLimits: {
        checkedAt: "2026-12-13T13:50:00.000Z",
        windows: [
          { id: "gemini-5h", kind: "session", label: "Gemini Models · 5-hour", usedPercent: 20 },
          { id: "gemini-weekly", kind: "weekly", label: "Gemini Models · Weekly", usedPercent: 10 },
        ],
      },
    });

    const nowMs = Date.parse("2026-12-13T13:51:00.000Z");
    expect(pooledDriverRemainingPercents([failedAg, okAg], "antigravity", nowMs)).toEqual([80, 90]);

    const okAg2 = makeProvider({
      instanceId: "antigravity",
      driver: "antigravity",
      usageLimits: {
        checkedAt: "2026-12-13T13:50:00.000Z",
        windows: [
          { id: "gemini-5h", kind: "session", label: "Gemini Models · 5-hour", usedPercent: 0 },
          { id: "gemini-weekly", kind: "weekly", label: "Gemini Models · Weekly", usedPercent: 30 },
        ],
      },
    });
    expect(pooledDriverRemainingPercents([okAg2, okAg], "antigravity", nowMs)).toEqual([90, 80]);
  });

  it("detects when a ready provider needs a limits refresh and surfaces failure status", () => {
    const missing = makeProvider({ instanceId: "antigravity", driver: "antigravity" });
    const failed = makeProvider({
      instanceId: "agy_2",
      driver: "antigravity",
      usageLimits: {
        checkedAt: "2026-12-13T13:50:00.000Z",
        windows: [],
        unavailable: { reason: "probeFailed" },
      },
    });
    const unsupported = makeProvider({
      instanceId: "agy_3",
      driver: "antigravity",
      usageLimits: {
        checkedAt: "2026-12-13T13:50:00.000Z",
        windows: [],
        unavailable: { reason: "unsupported" },
      },
    });
    const ok = makeProvider({
      instanceId: "agy_4",
      driver: "antigravity",
      usageLimits: {
        checkedAt: "2026-12-13T13:50:00.000Z",
        windows: [{ id: "gemini-5h", kind: "session", label: "Gemini · 5-hour", usedPercent: 10 }],
      },
    });

    expect(providerNeedsLimitsRefresh(missing)).toBe(true);
    expect(providerNeedsLimitsRefresh(failed)).toBe(true);
    expect(providerNeedsLimitsRefresh(unsupported)).toBe(false);
    expect(providerNeedsLimitsRefresh(ok)).toBe(false);

    expect(providerStatusText(missing, { refreshing: true })).toBe("取得中…");
    expect(providerStatusText(failed)).toBe("取得失敗");
    expect(providerStatusText(unsupported)).toBe("利用枠なし");
    expect(providerStatusText(ok)).toBe("接続済");
  });
});
