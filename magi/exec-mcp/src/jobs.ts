import { lstatSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import {
  runBlockingCommand,
  type BlockingCommandInput,
  type BlockingCommandResult,
} from "./runner.ts";

type Report =
  | BlockingCommandResult
  | {
      status: "running";
      job_id: string;
      reason: "called" | "renew";
      stdoutTail: string;
      stderrTail: string;
    };

type Job = {
  controller: AbortController;
  stdoutTail: string;
  stderrTail: string;
  result?: BlockingCommandResult | Error;
  notify?: (reason?: "called" | "renew") => void;
};

// One registry per stdio session. Renew only the transport call before Codex's
// deadline. The process and its output buffers live across waits.
export class Jobs {
  private jobs = new Map<string, Job>();
  private leaseMs: number;
  constructor(leaseMs = 115 * 60_000) {
    this.leaseMs = leaseMs;
  }

  wake() {
    for (const job of this.jobs.values()) job.notify?.("called");
  }

  close() {
    for (const job of this.jobs.values()) job.controller.abort();
    this.jobs.clear();
  }

  listen(endpoint: string) {
    const server = createServer((socket) => {
      socket.destroy();
      this.wake();
    });
    server.on("error", (error) => console.error("MAGI wake channel unavailable", error));
    if (process.platform !== "win32" && lstatSync(endpoint, { throwIfNoEntry: false })?.isSocket()) {
      unlinkSync(endpoint);
    }
    return server.listen(endpoint).unref();
  }

  async wait(
    input: BlockingCommandInput,
    id?: string,
    signal?: AbortSignal,
    root?: string,
    cancel = false,
  ): Promise<Report> {
    signal?.throwIfAborted();
    const key = id ?? randomUUID();
    if (id === undefined) {
      if (cancel) throw new Error("cancel requires job_id");
      if (this.jobs.size >= 32) throw new Error("Collect or cancel pending jobs first.");
      const job: Job = { controller: new AbortController(), stdoutTail: "", stderrTail: "" };
      this.jobs.set(key, job);
      const finish = (result: BlockingCommandResult | Error) => {
        job.result = result;
        job.notify?.();
      };
      void runBlockingCommand(
        { ...input, timeoutMs: 0 },
        {
          allowedRoot: root,
          signal: job.controller.signal,
          onOutput(stdout, stderr) {
            job.stdoutTail = stdout;
            job.stderrTail = stderr;
          },
        },
      ).then(finish, (error) => finish(error instanceof Error ? error : new Error(String(error))));
    } else if (input.command !== undefined || input.executable !== undefined) {
      throw new Error("Pass only job_id to resume an existing job.");
    }
    const job = this.jobs.get(key);
    if (!job) throw new Error("Unknown job_id in this session. Do not restart automatically.");
    if (job.notify) throw new Error("Already waiting for this job.");
    const stop = () => job.controller.abort();
    if (cancel && !job.result) stop();
    return new Promise<Report>((resolve, reject) => {
      const timer = setTimeout(() => job.notify?.("renew"), this.leaseMs).unref();
      signal?.addEventListener("abort", stop, { once: true });
      job.notify = (reason) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", stop);
        delete job.notify;
        if (job.result) {
          this.jobs.delete(key);
          if (job.result instanceof Error) reject(job.result);
          else resolve(job.result);
        } else if (reason) {
          resolve({
            status: "running",
            job_id: key,
            reason,
            stdoutTail: job.stdoutTail,
            stderrTail: job.stderrTail,
          });
        }
      };
      if (job.result) job.notify();
    });
  }
}
