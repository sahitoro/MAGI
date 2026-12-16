import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { describe, it } from "node:test";
import { handleMcpMessage } from "../src/mcpServer.ts";
import { runBlockingCommand } from "../src/runner.ts";
import { Jobs } from "../src/jobs.ts";
import { connect } from "node:net";
import { once } from "node:events";
import { randomUUID } from "node:crypto";

describe("magi/exec-mcp", () => {
  it(
    "returns shell output on steer and resumes the same stdio job",
    { timeout: 20000 },
    async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "magi-wait-"));
      const name = "magi-" + randomUUID();
      const endpoint =
        process.platform === "win32" ? "\\\\.\\pipe\\" + name : path.join(os.tmpdir(), name);
      const child = spawn(
        process.execPath,
        [path.resolve(import.meta.dirname, "../cli.ts"), "--root", dir],
        {
          env: { ...process.env, MAGI_EXEC_WAKE: endpoint },
          windowsHide: true,
        },
      );
      const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
      const call = async (id: number, args: object) => {
        child.stdin.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            method: "tools/call",
            params: { name: "run_blocking_command", arguments: args },
          }) + "\n",
        );
        const reply = JSON.parse((await lines.next()).value);
        assert.equal(reply.id, id);
        return JSON.parse(reply.result.content[0].text);
      };
      const watcher = fs.watch(dir);
      try {
        const ready = once(watcher, "change");
        const pending = call(1, {
          timeout_ms: 0,
          command:
            process.platform === "win32"
              ? "Write-Output $PID; New-Item ready | Out-Null; while (!(Test-Path resume)) { Start-Sleep -Milliseconds 50 }; Write-Output $PID"
              : "echo $$; touch ready; while [ ! -e resume ]; do sleep 0.05; done; echo $$",
        });
        await ready;
        connect(endpoint).end();
        const running = await pending;
        assert.equal(running.reason, "called");
        fs.writeFileSync(path.join(dir, "resume"), "");
        const done = await call(2, { job_id: running.job_id });
        assert.equal(done.status, "completed");
        const pids = done.stdoutTail.trim().split(/\s+/);
        assert.match(pids[0], /^\d+$/);
        assert.deepEqual(pids, [pids[0], pids[0]]);
      } finally {
        watcher.close();
        child.stdin.end();
        if (child.exitCode === null) await once(child, "close");
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );
  it("wakes over the session pipe and collects the original process exactly once", async () => {
    const jobs = new Jobs();
    const name = "magi-" + randomUUID();
    const endpoint =
      process.platform === "win32" ? "\\\\.\\pipe\\" + name : path.join(os.tmpdir(), name);
    const server = jobs.listen(endpoint);
    try {
      await once(server, "listening");
      const wait = jobs.wait({
        executable: process.execPath,
        args: ["-e", "setTimeout(()=>console.log('done'),500)"],
      });
      connect(endpoint).end();
      const running = await wait;
      assert.equal(running.status, "running");
      assert.equal(running.reason, "called");
      const result = await jobs.wait({}, running.job_id);
      assert.equal(result.status, "completed");
      assert.equal(result.stdoutTail.trim(), "done");
      await assert.rejects(jobs.wait({}, running.job_id), /Unknown/);
    } finally {
      server.close();
      jobs.close();
    }
  });

  it("renews the wait without terminating the child and supports explicit cancellation", async () => {
    const jobs = new Jobs(250);
    try {
      const running = await jobs.wait({
        executable: process.execPath,
        args: ["-e", "setTimeout(()=>{},60000)"],
      });
      assert.equal(running.status, "running");
      assert.equal(running.reason, "renew");
      await assert.rejects(jobs.wait({ command: "echo duplicate" }, running.job_id), /only job_id/);
      const stopped = await jobs.wait({}, running.job_id, undefined, undefined, true);
      assert.equal(stopped.status, "aborted");
    } finally {
      jobs.close();
    }
  });
  it("runs a command to completion and returns structured output", async () => {
    const result = await runBlockingCommand({
      executable: process.execPath,
      args: ["-e", "console.log('line1'); console.log('line2');"],
    });
    assert.equal(result.status, "completed");
    assert.equal(result.exitCode, 0);
    assert.equal(result.truncated, false);
    assert.match(result.stdoutTail, /line1\nline2/);
    assert.deepEqual(result.errorSummary, []);
  });

  it("captures non-zero exit code and extracts error summary", async () => {
    const result = await runBlockingCommand({
      executable: process.execPath,
      args: ["-e", "console.error('AssertionError: expected 1 to equal 2'); process.exit(2);"],
    });
    assert.equal(result.status, "failed");
    assert.equal(result.exitCode, 2);
    assert.ok(result.errorSummary.some((line) => line.includes("AssertionError")));
  });

  it("enforces timeout and kills the process", async () => {
    const result = await runBlockingCommand({
      executable: process.execPath,
      args: ["-e", "setTimeout(() => console.log('late'), 15000);"],
      timeoutMs: 300,
    });
    assert.equal(result.status, "timed_out");
    assert.ok(result.durationMs < 5000);
  });

  it("truncates long output to tail lines", async () => {
    const result = await runBlockingCommand({
      executable: process.execPath,
      args: ["-e", "for (let i = 1; i <= 50; i++) console.log('row-' + i);"],
      maxOutputLines: 10,
    });
    assert.equal(result.status, "completed");
    assert.equal(result.truncated, true);
    assert.match(result.stdoutTail, /row-50/);
    assert.doesNotMatch(result.stdoutTail, /row-1\n/);
  });

  it("rejects cwd outside allowedRoot", async () => {
    const allowedRoot = path.resolve(process.cwd(), "MAGI", "MAGIv3");
    await assert.rejects(
      () =>
        runBlockingCommand(
          {
            executable: process.execPath,
            args: ["-e", "console.log('ok')"],
            cwd: path.resolve(allowedRoot, ".."),
          },
          { allowedRoot },
        ),
      /outside allowed root/i,
    );
  });

  it("answers MCP initialize, tools/list, and tools/call", async () => {
    const init = (await handleMcpMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
    })) as { result: { serverInfo: { name: string } } };
    assert.equal(init.result.serverInfo.name, "magi-exec");

    const list = (await handleMcpMessage({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
    })) as { result: { tools: Array<{ name: string }> } };
    assert.deepEqual(
      list.result.tools.map((t) => t.name),
      ["run_blocking_command"],
    );

    const call = (await handleMcpMessage({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "run_blocking_command",
        arguments: {
          executable: process.execPath,
          args: ["-e", "setTimeout(() => console.log('done-after-wait'), 250);"],
          timeout_ms: 5000,
        },
      },
    })) as { result: { isError: boolean; content: Array<{ text: string }> } };
    assert.equal(call.result.isError, false);
    const parsed = JSON.parse(call.result.content[0]!.text) as {
      status: string;
      stdoutTail: string;
    };
    assert.equal(parsed.status, "completed");
    assert.match(parsed.stdoutTail, /done-after-wait/);
  });

  it("preserves exact non-zero exit code through shell command mode", async () => {
    const result = await runBlockingCommand({
      command:
        process.platform === "win32"
          ? `& "${process.execPath}" -e "console.log('exact-exit'); process.exit(7)"`
          : `"${process.execPath}" -e "console.log('exact-exit'); process.exit(7)"`,
    });
    assert.equal(result.status, "failed");
    assert.equal(result.exitCode, 7);
    assert.match(result.stdoutTail, /exact-exit/);
  });

  it("cancels an in-flight request via notifications/cancelled, kills child+grandchild trees, and keeps concurrent jobs running", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "exec-mcp-cancel-"));
    const pidFile = path.join(tempDir, "grandchild.pid");
    const runCountFile = path.join(tempDir, "runs.txt");
    const cliPath = path.resolve(import.meta.dirname, "../cli.ts");
    const child = spawn(process.execPath, [cliPath, "--root", tempDir], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    const responses = new Map<number, Record<string, unknown>>();
    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
    rl.on("line", (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line) as { id?: number };
      if (typeof msg.id === "number") {
        responses.set(msg.id, msg);
      }
    });

    try {
      const send = (msg: object) => {
        child.stdin.write(`${JSON.stringify(msg)}\n`);
      };
      const waitForResponse = async (id: number, timeoutMs = 8000) => {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          const found = responses.get(id);
          if (found) return found;
          await new Promise((r) => setTimeout(r, 25));
        }
        throw new Error(`Timed out waiting for response ${id}`);
      };

      send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
      await waitForResponse(1);

      // Start slow job that spawns a long-lived grandchild and writes its PID.
      const slowScript = `
        const fs = require("node:fs");
        const { spawn } = require("node:child_process");
        fs.appendFileSync(${JSON.stringify(runCountFile)}, "started\\n");
        const gc = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
        fs.writeFileSync(${JSON.stringify(pidFile)}, String(gc.pid));
        setInterval(() => {}, 1000);
      `;
      send({
        jsonrpc: "2.0",
        id: 101,
        method: "tools/call",
        params: {
          name: "run_blocking_command",
          arguments: {
            executable: process.execPath,
            args: ["-e", slowScript],
            cwd: tempDir,
            timeout_ms: 30_000,
          },
        },
      });

      // Start concurrent independent job that should complete cleanly.
      send({
        jsonrpc: "2.0",
        id: 102,
        method: "tools/call",
        params: {
          name: "run_blocking_command",
          arguments: {
            executable: process.execPath,
            args: ["-e", "setTimeout(() => console.log('independent-ok'), 350);"],
            cwd: tempDir,
            timeout_ms: 10_000,
          },
        },
      });

      // Wait until grandchild PID exists and is alive.
      const deadline = Date.now() + 5000;
      let grandchildPid = 0;
      while (Date.now() < deadline) {
        if (fs.existsSync(pidFile)) {
          grandchildPid = Number(fs.readFileSync(pidFile, "utf8").trim());
          if (grandchildPid > 0) break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.ok(grandchildPid > 0, "Expected grandchild process to spawn");

      // Cancel ONLY request 101 using Codex notifications/cancelled wire format.
      send({
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId: 101, reason: "user_cancelled" },
      });

      const cancelledResp = (await waitForResponse(101)) as {
        result: { content: Array<{ text: string }> };
      };
      const cancelledPayload = JSON.parse(cancelledResp.result.content[0]!.text) as {
        status: string;
      };
      assert.equal(cancelledPayload.status, "aborted");

      // Grandchild must be dead soon after cancellation.
      const killDeadline = Date.now() + 4000;
      let alive = true;
      while (Date.now() < killDeadline) {
        try {
          process.kill(grandchildPid, 0);
          await new Promise((r) => setTimeout(r, 40));
        } catch {
          alive = false;
          break;
        }
      }
      assert.equal(alive, false, `Expected grandchild PID ${grandchildPid} to exit on cancel`);

      // Concurrent job 102 must still finish normally.
      const concurrentResp = (await waitForResponse(102)) as {
        result: { isError: boolean; content: Array<{ text: string }> };
      };
      assert.equal(concurrentResp.result.isError, false);
      const concurrentPayload = JSON.parse(concurrentResp.result.content[0]!.text) as {
        status: string;
        stdoutTail: string;
      };
      assert.equal(concurrentPayload.status, "completed");
      assert.match(concurrentPayload.stdoutTail, /independent-ok/);
      assert.equal(fs.readFileSync(runCountFile, "utf8").trim().split(/\r?\n/).length, 1);
    } finally {
      rl.close();
      child.kill();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("aborts active jobs and avoids double execution when stdio closes", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "exec-mcp-close-"));
    const pidFile = path.join(tempDir, "close-grandchild.pid");
    const markerFile = path.join(tempDir, "ran.txt");
    const cliPath = path.resolve(import.meta.dirname, "../cli.ts");
    const child = spawn(process.execPath, [cliPath, "--root", tempDir], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    const responses = new Map<number, Record<string, unknown>>();
    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
    rl.on("line", (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line) as { id?: number };
      if (typeof msg.id === "number") responses.set(msg.id, msg);
    });

    try {
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n`,
      );
      const initDeadline = Date.now() + 5000;
      while (Date.now() < initDeadline && !responses.has(1)) {
        await new Promise((r) => setTimeout(r, 20));
      }
      assert.ok(responses.has(1));

      const script = `
        const fs = require("node:fs");
        const { spawn } = require("node:child_process");
        fs.appendFileSync(${JSON.stringify(markerFile)}, "run\\n");
        const gc = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
        fs.writeFileSync(${JSON.stringify(pidFile)}, String(gc.pid));
        setInterval(() => {}, 1000);
      `;
      child.stdin.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 201,
          method: "tools/call",
          params: {
            name: "run_blocking_command",
            arguments: {
              executable: process.execPath,
              args: ["-e", script],
              cwd: tempDir,
              timeout_ms: 30_000,
            },
          },
        })}\n`,
      );

      const pidDeadline = Date.now() + 5000;
      let grandchildPid = 0;
      while (Date.now() < pidDeadline) {
        if (fs.existsSync(pidFile)) {
          grandchildPid = Number(fs.readFileSync(pidFile, "utf8").trim());
          if (grandchildPid > 0) break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.ok(grandchildPid > 0, "Expected grandchild PID before stdin close");

      // Close stdin to simulate Codex disconnect / session shutdown.
      child.stdin.end();

      // Server process should exit cleanly and grandchild must die.
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("Server did not exit on stdin close")),
          5000,
        );
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });

      const killDeadline = Date.now() + 4000;
      let alive = true;
      while (Date.now() < killDeadline) {
        try {
          process.kill(grandchildPid, 0);
          await new Promise((r) => setTimeout(r, 40));
        } catch {
          alive = false;
          break;
        }
      }
      assert.equal(alive, false, `Expected grandchild PID ${grandchildPid} to exit on stdin close`);
      assert.equal(fs.readFileSync(markerFile, "utf8").trim().split(/\r?\n/).length, 1);
    } finally {
      rl.close();
      if (child.exitCode === null) child.kill();
      fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});

it("rejects an external junction and checks cancellation before spawn", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "magi-root-"));
  try {
    fs.symlinkSync(os.tmpdir(), path.join(root, "outside"), "junction");
    await assert.rejects(
      runBlockingCommand({ command: "echo test", cwd: "outside" }, { allowedRoot: root }),
      /outside allowed root/,
    );
    fs.mkdirSync(path.join(root, "..valid"));
    await assert.rejects(
      runBlockingCommand(
        { command: "echo test", cwd: "..valid" },
        { allowedRoot: root, signal: AbortSignal.abort() },
      ),
      { name: "AbortError" },
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
