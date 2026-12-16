import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  Bell,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  CircleDashed,
  CirclePause,
  Clock3,
  Folder,
  MessageCircleQuestion,
  Plus,
  ShieldCheck,
} from "lucide-react";
import { useState } from "react";

import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import {
  useAllEnvironmentShellsBootstrapped,
  useProjects,
  useVisibleThreadShells,
} from "../state/entities";
import { usePrimaryEnvironment } from "../state/environments";
import { sortScopedProjectsForSidebar } from "./Sidebar.logic";
import { usePushControls } from "./settings/NotificationSettings";
import { Button } from "./ui/button";
import { Sheet, SheetPopup, SheetTitle, SheetHeader, SheetDescription } from "./ui/sheet";
import { SidebarInset, useSidebarMobile } from "./ui/sidebar";

function jobState(thread: EnvironmentThreadShell): keyof typeof groups {
  if (thread.hasPendingApprovals || thread.pendingSubagentRequest === "approval") return "approval";
  if (
    thread.hasPendingUserInput ||
    thread.pendingSubagentRequest === "user_input" ||
    (thread.pendingGuestMessageCount ?? 0) > 0
  )
    return "question";
  if (
    thread.remoteWorking ||
    threadRuntimeIsActive(thread.runtime) ||
    backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks)
  )
    return "running";
  if (thread.hasActionableProposedPlan) return "plan";
  switch (thread.latestRun?.status) {
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
    case "interrupted":
      return "stopped";
    default:
      return "idle";
  }
}

const groups = {
  approval: 0,
  question: 0,
  plan: 0,
  running: 1,
  completed: 2,
  failed: 2,
  stopped: 2,
  idle: 2,
} as const;
const pageSize = 25;

function MobileNotifications() {
  const gt = useGT();
  const { description, control } = usePushControls();
  return (
    <>
      <SheetHeader>
        <SheetTitle>{gt`Notifications`}</SheetTitle>
        <SheetDescription role="status">{description}</SheetDescription>
      </SheetHeader>
      <div className="px-5 pb-5">{control}</div>
    </>
  );
}

function ProjectPicker({
  projects,
  connected,
}: {
  projects: EnvironmentProject[];
  connected: boolean;
}) {
  const gt = useGT();
  const handleNewThread = useNewThreadHandler();
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const matches = projects.filter((p) =>
    (p.title + " " + p.workspaceRoot).toLowerCase().includes(query.trim().toLowerCase()),
  );
  async function open(project: EnvironmentProject) {
    setFailed(false);
    setOpening(true);
    try {
      const draft = await handleNewThread(scopeProjectRef(project.environmentId, project.id));
      if (draft === null) setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setOpening(false);
    }
  }
  return (
    <>
      <SheetHeader>
        <SheetTitle>{gt`New job`}</SheetTitle>
        <SheetDescription>{gt`Choose a project on this PC, then write your request.`}</SheetDescription>
      </SheetHeader>
      <div className="min-h-0 overflow-y-auto overscroll-contain px-5 pb-4">
        {projects.length > 5 && (
          <input
            type="search"
            aria-label={gt`Search projects`}
            placeholder={gt`Search projects`}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="mb-3 h-11 w-full rounded-xl border bg-muted/40 px-3 text-base"
          />
        )}
        {failed && (
          <p
            role="alert"
            className="text-sm text-destructive"
          >{gt`Could not open this project. Try again.`}</p>
        )}
        {!connected && <p role="status">{gt`Waiting for PC connection`}</p>}
        {matches.length === 0 && (
          <p className="py-4 text-sm text-muted-foreground">{gt`No matching projects`}</p>
        )}
        {matches.map((project) => (
          <button
            type="button"
            key={project.id}
            disabled={opening || !connected}
            onClick={() => void open(project)}
            className="flex w-full items-center gap-3 border-b py-3 text-left last:border-0 active:bg-muted disabled:opacity-50"
          >
            <Folder className="size-5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 grow">
              <span className="block truncate font-medium">{project.title}</span>
              <span className="block truncate text-xs text-muted-foreground" dir="rtl">
                <bdi>{project.workspaceRoot}</bdi>
              </span>
            </span>
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
          </button>
        ))}
      </div>
    </>
  );
}

export function MagiMobileHome() {
  const gt = useGT();
  const pc = usePrimaryEnvironment();
  const connected = pc?.connection.phase === "connected";
  const ready = useAllEnvironmentShellsBootstrapped();
  const { setOpenMobile } = useSidebarMobile();
  const [panel, setPanel] = useState<"projects" | "notifications" | null>(null);
  const [filter, setFilter] = useState(-1);
  const [limit, setLimit] = useState(pageSize);
  const threads = useVisibleThreadShells().filter(
    (t) => t.environmentId === pc?.environmentId && t.archivedAt == null,
  );
  const projects = sortScopedProjectsForSidebar(
    useProjects().filter((p) => p.environmentId === pc?.environmentId && p.archivedAt == null),
    threads,
    "updated_at",
  );
  const titles = new Map(projects.map((p) => [p.id, p.title]));
  const jobs = threads
    .filter((t) => titles.has(t.projectId))
    .map((thread) => {
      const state = jobState(thread);
      return { thread, state, group: groups[state] };
    })
    .toSorted((a, b) => a.group - b.group || b.thread.updatedAt.localeCompare(a.thread.updatedAt));
  const shown = filter === -1 ? jobs : jobs.filter((job) => job.group === filter);
  const tabs = [gt`All`, gt`Needs attention`, gt`Running`, gt`History`];
  const statuses = {
    approval: [gt`Approval needed`, ShieldCheck, "text-warning"],
    question: [gt`Reply needed`, MessageCircleQuestion, "text-warning"],
    plan: [gt`Review plan`, MessageCircleQuestion, "text-warning"],
    running: [gt`Running`, CircleDashed, "text-info"],
    completed: [gt`Completed`, CheckCircle2, "text-success"],
    failed: [gt`Failed`, CircleAlert, "text-destructive"],
    stopped: [gt`Stopped`, CirclePause, "text-muted-foreground"],
    idle: [gt`History`, Clock3, "text-muted-foreground"],
  } as const;
  const dates = new Intl.DateTimeFormat(undefined, {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  return (
    <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
      <div className="pl-safe pr-safe flex min-h-0 flex-1 flex-col">
        <header className="flex items-center gap-2 py-1 pr-3 pl-14">
          <img src="/magi-192.png" width={28} height={28} alt="" className="rounded-lg" />
          <strong className="tracking-widest">シン・MAGI v2</strong>
          <span
            role="status"
            className="ml-auto flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
          >
            <span
              className={
                connected
                  ? "size-2 shrink-0 rounded-full bg-success"
                  : "size-2 shrink-0 rounded-full bg-warning"
              }
            />
            <span className="truncate">{connected ? pc.label : gt`Waiting for PC connection`}</span>
          </span>
          <Button
            size="icon-lg"
            variant="ghost"
            aria-label={gt`Notifications`}
            onClick={() => setPanel("notifications")}
          >
            <Bell />
          </Button>
        </header>
        <h1 className="px-5 pt-3 pb-4 text-3xl font-bold tracking-tight">{gt`Jobs`}</h1>
        <div className="flex shrink-0 gap-1 overflow-x-auto border-b px-3">
          {tabs.map((label, i) => {
            const count = jobs.filter((job) => job.group === i - 1).length;
            return (
              <button
                key={label}
                type="button"
                aria-pressed={filter === i - 1}
                className="flex min-h-11 shrink-0 items-center gap-1.5 border-b-2 border-transparent px-2 text-sm font-medium text-muted-foreground aria-pressed:border-foreground aria-pressed:text-foreground"
                onClick={() => {
                  setFilter(i - 1);
                  setLimit(pageSize);
                }}
              >
                {label}
                {i > 0 && i < 3 && count > 0 && (
                  <span className="rounded-full bg-muted px-1.5 text-xs tabular-nums">{count}</span>
                )}
              </button>
            );
          })}
        </div>
        <section
          key={filter}
          aria-label={gt`Jobs`}
          className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both overscroll-contain px-5"
        >
          {shown.slice(0, limit).map(({ thread, state }) => {
            const d = new Date(thread.updatedAt);
            const [label, Icon, color] = statuses[state];
            return (
              <Link
                key={thread.id}
                to="/$environmentId/$threadId"
                params={{ environmentId: thread.environmentId, threadId: thread.id }}
                className="flex items-center gap-3 border-b py-4 active:bg-muted"
              >
                <div className="min-w-0 grow">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className={`flex items-center gap-1.5 font-medium ${color}`}>
                      <Icon className="size-4" />
                      {label}
                    </span>
                    <time dateTime={thread.updatedAt} className="text-muted-foreground">
                      {Number.isNaN(d.getTime()) ? "—" : dates.format(d)}
                    </time>
                  </div>
                  <p className="mt-1.5 line-clamp-2 text-base font-medium wrap-anywhere">
                    {thread.title}
                  </p>
                  <p className="mt-1 truncate text-xs text-muted-foreground">
                    {titles.get(thread.projectId)}
                  </p>
                </div>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </Link>
            );
          })}
          {shown.length > limit && (
            <div className="flex justify-center py-4">
              <Button
                variant="outline"
                onClick={() => setLimit(limit + pageSize)}
              >{gt`Show more`}</Button>
            </div>
          )}
          {!shown.length && (
            <p
              role="status"
              className="mx-auto max-w-xs py-16 text-center text-sm text-muted-foreground"
            >
              {!connected
                ? gt`Check Tailscale and make sure MAGI is running on the PC.`
                : !ready
                  ? gt`Loading projects…`
                  : !projects.length
                    ? gt`Add a project from the sidebar to start your first job.`
                    : filter === -1
                      ? gt`Start a new job to send a request to your PC.`
                      : gt`No jobs in this view`}
            </p>
          )}
        </section>
        <footer className="shrink-0 border-t pb-safe">
          <div className="flex justify-center px-5 py-3">
            {projects.length || !ready ? (
              <Button
                size="lg"
                disabled={!connected || !projects.length}
                onClick={() => setPanel("projects")}
              >
                <Plus />
                {gt`New job`}
              </Button>
            ) : (
              <Button size="lg" onClick={() => setOpenMobile(true)}>{gt`Open sidebar`}</Button>
            )}
          </div>
        </footer>
        <Sheet
          open={panel !== null}
          onOpenChange={(open) => {
            if (!open) setPanel(null);
          }}
        >
          <SheetPopup side="bottom" className="max-h-[85dvh]">
            <div className="flex min-h-0 flex-col pb-safe">
              {panel === "notifications" ? (
                <MobileNotifications />
              ) : panel === "projects" ? (
                <ProjectPicker projects={projects} connected={connected} />
              ) : null}
            </div>
          </SheetPopup>
        </Sheet>
      </div>
    </SidebarInset>
  );
}
