import type { ProjectMonitorCase, ProjectMonitorSnapshot } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  attentionCount,
  buildCommand,
  parseTaskLines,
  progressLabel,
  selectCase,
} from "./radarLogic";

const snapshot = (patch: Partial<ProjectMonitorSnapshot>) =>
  ({
    completedEffort: 60,
    remainingEffort: 40,
    totalEffort: 100,
    unestimatedTasks: 0,
    requests: [],
    ...patch,
  }) as unknown as ProjectMonitorSnapshot;

describe("progressLabel", () => {
  it("follows a re-estimate and never claims 100% for unknown work", () => {
    expect(progressLabel(snapshot({}))).toBe("60.0%");
    expect(progressLabel(snapshot({ remainingEffort: 80, totalEffort: 140 }))).toBe("42.9%");
    expect(
      progressLabel(snapshot({ completedEffort: 0, remainingEffort: 0, totalEffort: 0 })),
    ).toBe("未計画");
    expect(progressLabel(snapshot({ unestimatedTasks: 1 }))).toBe("暫定 60.0%");
    expect(
      progressLabel(snapshot({ remainingEffort: 0, totalEffort: 60, unestimatedTasks: 1 })),
    ).toBe("暫定（未見積もりあり）");
    expect(progressLabel(snapshot({ remainingEffort: 0, totalEffort: 60 }))).toBe("100.0%");
  });
});

describe("attentionCount", () => {
  it("counts open requests and refused writes", () => {
    const item = {
      snapshot: snapshot({
        requests: [
          { status: "pending" },
          { status: "answered" },
          { status: "acknowledged" },
        ] as never,
      }),
      sync: { conflicts: [{}] },
    } as unknown as ProjectMonitorCase;
    expect(attentionCount(item)).toBe(3);
  });
});

describe("buildCommand", () => {
  it("rejects infinite effort in forms and task lines", () => {
    expect(
      buildCommand("reestimate", { taskId: "T1", remaining: "Infinity", reason: "x" }),
    ).toContain("0以上");
    expect(parseTaskLines("T1 | 実装 | Infinity | 確認")).toContain("0以上");
  });

  it("requires evidence for completion and for earned effort", () => {
    expect(buildCommand("complete", { taskId: "T1", earned: "5" })).toContain("根拠");
    expect(buildCommand("progress", { taskId: "T1", earned: "5", summary: "x" })).toContain("根拠");
    expect(
      buildCommand("complete", { taskId: "T1", earned: "5", evidence: "a.log\n\nb.log" }),
    ).toEqual({ type: "complete", taskId: "T1", earned: 5, evidence: ["a.log", "b.log"] });
  });

  it("keeps an empty remaining effort as unestimated", () => {
    expect(
      buildCommand("reestimate", { taskId: "T1", remaining: "", reason: "不明" }),
    ).toMatchObject({
      remaining: null,
      confidence: "medium",
    });
    expect(buildCommand("reestimate", { taskId: "T1", remaining: "-1", reason: "x" })).toContain(
      "0以上",
    );
  });
});

describe("parseTaskLines", () => {
  it("reads tasks and reports the line that is incomplete", () => {
    expect(parseTaskLines("T1 | 実装 | 30 | 試験が通る\nT2|検証||確認|T1")).toEqual([
      { id: "T1", name: "実装", effort: 30, acceptance: "試験が通る", dependsOn: [] },
      { id: "T2", name: "検証", effort: null, acceptance: "確認", dependsOn: ["T1"] },
    ]);
    expect(parseTaskLines("T1 | 実装")).toContain("受入条件");
  });
});

describe("selectCase", () => {
  it("never swaps a missing case for another one", () => {
    const only = [{ pmProjectId: "research" }] as unknown as ProjectMonitorCase[];
    expect(selectCase(only, undefined)?.pmProjectId).toBe("research");
    expect(selectCase(only, "test-case")).toBeUndefined();
  });
});
