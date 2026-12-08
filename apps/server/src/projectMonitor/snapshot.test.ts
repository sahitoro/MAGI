import { describe, expect, it } from "@effect/vitest";

import { classifyFailure, normalizeSnapshot, normalizeSync } from "./snapshot.ts";

const raw = {
  project_id: "demo",
  name: "デモ案件",
  revision: 4,
  status: "ready",
  baseline_effort: 100,
  tasks: [
    { id: "A", status: "completed", completed_effort: 60, remaining_effort: 0 },
    { id: "B", status: "ready", completed_effort: 0, remaining_effort: 80, depends_on: ["A", "C"] },
    { id: "C", status: "ready", completed_effort: 0, remaining_effort: null },
    { id: "D", status: "cancelled", completed_effort: 5, remaining_effort: 5 },
  ],
  requests: [
    { id: "R1", status: "pending", blocking_tasks: ["C"], request_revision: 1 },
    { id: "R2", status: "answered", blocking_tasks: [], request_revision: 2 },
  ],
  effort_history: [{ revision: 4, after_done: 60, after_total: 140, reason: "再見積もり" }],
};

describe("normalizeSnapshot", () => {
  it("keeps unestimated apart from zero and leaves cancelled tasks out of totals", () => {
    const snapshot = normalizeSnapshot(raw, "demo")!;
    expect(snapshot).toMatchObject({
      completedEffort: 60,
      remainingEffort: 80,
      totalEffort: 140,
      unestimatedTasks: 1,
      pendingRequests: 1,
    });
    expect(snapshot.tasks.map((task) => task.remainingEffort)).toEqual([0, 80, null, 5]);
    expect(snapshot.tasks.map((task) => task.blockedBy)).toEqual([[], ["C"], ["R1"], []]);
    expect(snapshot.history[0]).toMatchObject({ done: 60, total: 140, reason: "再見積もり" });
  });

  it("rejects output without a revision", () => {
    expect(normalizeSnapshot({ name: "x" }, "demo")).toBeNull();
    expect(normalizeSnapshot("not json", "demo")).toBeNull();
  });
});

describe("normalizeSync", () => {
  it("keeps what a refused event tried to write", () => {
    const sync = normalizeSync({
      unconfirmed: [],
      conflicts: [
        {
          event_id: "e1",
          type: "task.progress",
          state: "conflict",
          receipt: { code: "CONFLICT_STALE" },
          payload: { earned_effort: 20 },
        },
      ],
      recent_applied: [],
    })!;
    expect(sync.conflicts[0]?.detail).toContain("CONFLICT_STALE");
    expect(sync.conflicts[0]?.detail).toContain('"earned_effort":20');
  });
});

describe("classifyFailure", () => {
  it("separates a missing CLI, an unknown project and other failures", () => {
    const output = { stdout: "", stderr: "" };
    expect(classifyFailure({ ...output, spawnFailed: true })).toBe("cli_missing");
    expect(
      classifyFailure({
        ...output,
        stderr: "Snapshot not found for project 'x'",
        spawnFailed: false,
      }),
    ).toBe("not_registered");
    expect(classifyFailure({ ...output, spawnFailed: false })).toBe("unavailable");
  });
});
