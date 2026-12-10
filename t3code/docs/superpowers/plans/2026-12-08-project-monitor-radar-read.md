# Project Monitor Radar Read Plan

## Goal

Implement roadmap stage 1 for one registered Project Monitor project: persist a MAGI project to Project Monitor ID mapping, read `pm status` and `pm responses`, retain the most recent successful snapshot, and show progress on the selected project's settings page.

## Scope and acceptance

- The first increment is read-only. No PM event write, outbox, task registration, or automatic progress recording is included.
- A user can configure the local `pm` executable and associate the current MAGI project with a PM `project_id`.
- The mapping and last successful snapshot survive a MAGI server restart.
- The UI distinguishes CLI missing, project not registered, and Drive/CLI unavailable; a prior snapshot remains visible with its last fetch time after a failed refresh.
- Radar shows completed and remaining EP, pending decisions, revision, and last applied/fetched timestamps. Unknown estimates remain distinct from zero.
- CLI invocation uses an argument array without a shell and requests UTF-8 output on Windows.

## Design

Add a typed `projectMonitor` read API to the environment contracts. The server handler authenticates with the existing environment read scope, stores mappings and cached snapshots under the server's state directory, invokes the configured CLI through `ProcessRunner`, and normalizes CLI JSON to a narrow response schema. The existing project settings view adds a small Project Monitor section for mapping, executable configuration, refresh, and Radar state.

## Stack and constraints

- TypeScript, Effect HTTP API, existing `ProcessRunner`, React settings UI.
- Keep all writes local to MAGI's state directory; do not change GAS or Project Monitor data.
- Do not run tests or builds in this task unless the user requests verification.
- Do not hardcode a machine-specific executable path.

## Work items

- [x] Inspect the stage 1 roadmap and existing API/UI patterns.
- [ ] Add contracts, persisted mapping/cache, and read-only server endpoints.
- [ ] Add the Project Monitor Radar settings UI.
- [ ] Review the diff and document what remains unverified.
