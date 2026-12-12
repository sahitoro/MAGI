import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  EnvironmentHttpApi,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import { annotateEnvironmentRequest, requireEnvironmentScope } from "../auth/http.ts";
import * as ProjectMonitorService from "./ProjectMonitorService.ts";
import { makeLongPlans } from "./longPlans.ts";

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "projectMonitor",
  Effect.fnUntraced(function* (handlers) {
    const service = yield* ProjectMonitorService.ProjectMonitorService;
    const plans = yield* makeLongPlans();
    return handlers
      .handle(
        "plans",
        Effect.fn("environment.projectMonitor.plans")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* plans.command(args.payload);
        }),
      )
      .handle(
        "radar",
        Effect.fn("environment.projectMonitor.radar")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* service.radar({ refresh: args.payload.refresh ?? false });
        }),
      )
      .handle(
        "configure",
        Effect.fn("environment.projectMonitor.configure")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthSettingsWriteScope);
          return yield* service.configure(args.payload);
        }),
      )
      .handle(
        "command",
        Effect.fn("environment.projectMonitor.command")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* service.command(args.payload);
        }),
      )
      .handle(
        "resume",
        Effect.fn("environment.projectMonitor.resume")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* service.resume(args.payload);
        }),
      );
  }),
);
