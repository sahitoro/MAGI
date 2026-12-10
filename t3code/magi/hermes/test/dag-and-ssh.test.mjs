import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { classifyRemoteSnapshot } from "../ssh-monitor.mjs";
import { validateDagPlan } from "../workflow-helpers.mjs";

const workers = new Map([
  ["codex", { instanceId: "codex", model: "gpt-5.4", quota: "available" }],
  ["claude", { instanceId: "claude", model: "sonnet", quota: "available" }],
]);

describe("Phase 5: generic DAG plan validation and wave partitioning", () => {
  it("partitions a multi-phase project into ordered execution waves", () => {
    const plan = {
      schemaVersion: 2,
      projectId: "proj-large",
      tasks: [
        {
          taskId: "phase-1-design",
          kind: "implementation",
          brief: "Design core interfaces",
          dependsOn: [],
          executorPolicy: ["claude"],
          acceptance: "Interfaces documented",
          maxAttempts: 2,
        },
        {
          taskId: "phase-2-backend",
          kind: "implementation",
          brief: "Implement backend module",
          dependsOn: ["phase-1-design"],
          executorPolicy: ["codex"],
          acceptance: "Unit tests pass",
          maxAttempts: 3,
        },
        {
          taskId: "phase-2-ui",
          kind: "implementation",
          brief: "Implement UI panel",
          dependsOn: ["phase-1-design"],
          executorPolicy: ["claude"],
          acceptance: "UI builds cleanly",
          maxAttempts: 2,
        },
        {
          taskId: "phase-3-hpc-wait",
          kind: "external_wait",
          brief: "Wait for remote cluster run",
          dependsOn: ["phase-2-backend"],
          executorPolicy: [],
          acceptance: "Remote job completed",
          maxAttempts: 1,
        },
        {
          taskId: "phase-4-final",
          kind: "synthesis",
          brief: "Combine all verified outputs",
          dependsOn: ["phase-2-ui", "phase-3-hpc-wait"],
          executorPolicy: [],
          acceptance: "Release ready",
          maxAttempts: 1,
        },
      ],
    };

    const dag = validateDagPlan(plan, "proj-large", workers);
    assert.equal(dag.waves.length, 4);
    assert.deepEqual(
      dag.waves.map((wave) => wave.map((t) => t.taskId)),
      [
        ["phase-1-design"],
        ["phase-2-backend", "phase-2-ui"],
        ["phase-3-hpc-wait"],
        ["phase-4-final"],
      ],
    );
  });

  it("rejects circular dependencies before launching any worker", () => {
    const cyclic = {
      schemaVersion: 2,
      projectId: "proj-large",
      tasks: [
        {
          taskId: "step-a",
          kind: "implementation",
          brief: "A",
          dependsOn: ["step-b"],
          executorPolicy: ["codex"],
          acceptance: "A done",
          maxAttempts: 1,
        },
        {
          taskId: "step-b",
          kind: "review",
          brief: "B",
          dependsOn: ["step-a"],
          executorPolicy: ["claude"],
          acceptance: "B done",
          maxAttempts: 1,
        },
      ],
    };

    assert.throws(() => validateDagPlan(cyclic, "proj-large", workers), /Circular dependency/i);
  });
});

describe("Phase 6: SSH log monitor deterministic classification (0 LLM while running)", () => {
  it("keeps needsLlm=false during normal running and SSH connection loss", () => {
    const running = classifyRemoteSnapshot({
      stdout: "JOBID STATE\n12345 RUNNING\niteration 42: energy=-102.34 Ry",
      exitCode: 0,
    });
    assert.equal(running.state, "running");
    assert.equal(running.needsLlm, false);

    const lost = classifyRemoteSnapshot({
      stderr: "ssh: connect to host hpc.example.edu port 22: Connection timed out",
      exitCode: 255,
    });
    assert.equal(lost.state, "connection_lost");
    assert.equal(lost.needsLlm, false);
  });

  it("sets needsLlm=true on completion, SCF non-convergence, OOM/walltime, and errors", () => {
    const done = classifyRemoteSnapshot({
      stdout: "total energy = -102.55 Ry\nJOB DONE.\n",
      exitCode: 0,
    });
    assert.equal(done.state, "completed");
    assert.equal(done.needsLlm, true);

    const scf = classifyRemoteSnapshot({
      stdout: "convergence NOT achieved after 100 iterations: stopping",
      exitCode: 0,
    });
    assert.equal(scf.state, "scf_not_converged");
    assert.equal(scf.needsLlm, true);

    const oom = classifyRemoteSnapshot({
      stderr: "slurmstepd: error: Detected 1 oom-kill event(s) in StepId=12345",
      exitCode: 137,
    });
    assert.equal(oom.state, "resource_exceeded");
    assert.equal(oom.needsLlm, true);

    const err = classifyRemoteSnapshot({
      stderr: "Traceback (most recent call last):\nValueError: invalid input",
      exitCode: 1,
    });
    assert.equal(err.state, "error");
    assert.equal(err.needsLlm, true);
  });
});
