import { executeConnectedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";
import { createEnvironmentCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  LongPlanInput,
  ProjectMonitorCommandInput,
  ProjectMonitorConfigInput,
  ProjectMonitorRadarInput,
  ProjectMonitorResumeInput,
} from "@t3tools/contracts";

import { connectionAtomRuntime } from "../connection/runtime";

// `pm` starts a process per project, so give a read of several projects room to finish.
const TIMEOUT_MS = 60_000;

export const projectMonitorEnvironment = {
  plans: createEnvironmentCommand(connectionAtomRuntime, {
    label: "environment-data:project-monitor:plans",
    execute: (input: LongPlanInput) =>
      executeConnectedEnvironmentHttpRequest({
        group: "projectMonitor",
        method: "POST",
        url: (urls) => urls.plans(),
        timeoutMs: TIMEOUT_MS,
        request: ({ client, headers }) => client.plans({ headers, payload: input }),
      }),
  }),
  radar: createEnvironmentCommand(connectionAtomRuntime, {
    label: "environment-data:project-monitor:radar",
    execute: (input: ProjectMonitorRadarInput) =>
      executeConnectedEnvironmentHttpRequest({
        group: "projectMonitor",
        method: "POST",
        url: (urls) => urls.radar(),
        timeoutMs: TIMEOUT_MS,
        request: ({ client, headers }) => client.radar({ headers, payload: input }),
      }),
  }),
  configure: createEnvironmentCommand(connectionAtomRuntime, {
    label: "environment-data:project-monitor:configure",
    execute: (input: ProjectMonitorConfigInput) =>
      executeConnectedEnvironmentHttpRequest({
        group: "projectMonitor",
        method: "POST",
        url: (urls) => urls.configure(),
        timeoutMs: TIMEOUT_MS,
        request: ({ client, headers }) => client.configure({ headers, payload: input }),
      }),
  }),
  command: createEnvironmentCommand(connectionAtomRuntime, {
    label: "environment-data:project-monitor:command",
    execute: (input: ProjectMonitorCommandInput) =>
      executeConnectedEnvironmentHttpRequest({
        group: "projectMonitor",
        method: "POST",
        url: (urls) => urls.command(),
        timeoutMs: TIMEOUT_MS,
        request: ({ client, headers }) => client.command({ headers, payload: input }),
      }),
  }),
  resume: createEnvironmentCommand(connectionAtomRuntime, {
    label: "environment-data:project-monitor:resume",
    execute: (input: ProjectMonitorResumeInput) =>
      executeConnectedEnvironmentHttpRequest({
        group: "projectMonitor",
        method: "POST",
        url: (urls) => urls.resume(),
        timeoutMs: TIMEOUT_MS,
        request: ({ client, headers }) => client.resume({ headers, payload: input }),
      }),
  }),
};
