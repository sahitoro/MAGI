import { describe, expect, it } from "vite-plus/test";

import { classifyFailure, normalizeSnapshot } from "./snapshot.ts";

const base = {
  project_id: "p",
  name: "案件",
  revision: 14,
  status: "ready",
  updated_at: "2026-12-07T23:59:16Z",
  applied_at: "2026-12-08T00:02:13Z",
};

describe("normalizeSnapshot", () => {
  it("sums completed and remaining effort and counts pending requests", () => {
    const snap = normalizeSnapshot(
      {
        ...base,
        tasks: [
          { id: "T1", completed_effort: 20, remaining_effort: 0, status: "completed" },
          { id: "T2", completed_effort: 10, remaining_effort: 35, status: "ready" },
        ],
        requests: [{ status: "pending", question: "secret" }, { status: "answered" }],
      },
      "p",
    );
    expect(snap).toMatchObject({
      completedEffort: 30,
      remainingEffort: 35,
      totalEffort: 65,
      pendingRequests: 1,
      unestimatedTasks: 0,
      revision: 14,
      name: "案件",
    });
    expect(JSON.stringify(snap)).not.toContain("secret");
  });

  it("keeps unestimated tasks distinct from zero remaining effort", () => {
    const snap = normalizeSnapshot(
      {
        ...base,
        tasks: [
          { id: "T1", completed_effort: 0, remaining_effort: 0, status: "completed" },
          { id: "T2", status: "ready" },
        ],
      },
      "p",
    );
    expect(snap?.unestimatedTasks).toBe(1);
    expect(snap?.totalEffort).toBe(0);
  });

  it("skips cancelled tasks and rejects malformed input", () => {
    expect(
      normalizeSnapshot(
        { ...base, tasks: [{ completed_effort: 5, remaining_effort: 5, status: "cancelled" }] },
        "p",
      )?.totalEffort,
    ).toBe(0);
    expect(normalizeSnapshot(null, "p")).toBeNull();
    expect(normalizeSnapshot({ ...base, revision: "x" }, "p")).toBeNull();
  });
});

describe("classifyFailure", () => {
  it("separates missing CLI, unregistered project and other failures", () => {
    expect(classifyFailure({ spawnFailed: true, stdout: "", stderr: "" })).toBe("cli_missing");
    expect(
      classifyFailure({
        spawnFailed: false,
        stdout: "",
        stderr: "error: Snapshot not found for project 'x'",
      }),
    ).toBe("not_registered");
    expect(classifyFailure({ spawnFailed: false, stdout: "", stderr: "boom" })).toBe("unavailable");
  });
});
