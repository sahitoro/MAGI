import { createFileRoute } from "@tanstack/react-router";

import { RadarPage, type RadarSearch } from "../components/radar/RadarPage";

export const Route = createFileRoute("/_chat/radar")({
  validateSearch: (raw: Record<string, unknown>): RadarSearch => ({
    case: typeof raw.case === "string" && raw.case ? raw.case : undefined,
  }),
  component: RadarPage,
});
