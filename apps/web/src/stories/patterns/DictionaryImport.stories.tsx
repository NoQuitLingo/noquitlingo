import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import type {
  LocalDictionaryImportCapabilitiesResponse,
  LocalDictionaryImportJobResponse,
  LocalDictionaryImportPlanResponse,
} from "@lumoralingo/api";
import { message, type MessageDescriptor } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";

import { Button } from "../../components/ui";
import { DictionaryImportPanel } from "../../views/settings/DictionaryImportPanel";

type Scenario =
  | "capability-loading"
  | "unavailable"
  | "empty"
  | "scan-warnings"
  | "scan-blocked"
  | "queued"
  | "running"
  | "cancelling"
  | "cancelled"
  | "completed"
  | "partial"
  | "failed"
  | "busy"
  | "refresh-failed";
type Job = LocalDictionaryImportJobResponse;

const dictionaryRoot = "/dictionaries";
const sourceIds = ["sample_learner", "sample_phrases"];
const capabilities: LocalDictionaryImportCapabilitiesResponse = {
  enabled: true,
  available: true,
  mode: "server-side",
  profile: "self-host",
  reason_code: "available",
  message: "Server-side dictionary import is available.",
  allowed_roots_configured: true,
  allowed_roots: [dictionaryRoot],
  root_statuses: [{ root: dictionaryRoot, exists: true, is_dir: true }],
  can_scan_server_paths: true,
  can_build_runtime_artifacts: true,
  artifact_dir: "/dictionary-artifacts",
  output_root: "/dictionary-imports",
  work_dir: "/dictionary-jobs",
  output_root_writable: true,
  work_dir_writable: true,
  max_concurrent_jobs: 1,
};

function createPlan(
  root: string,
  blocked = false,
): LocalDictionaryImportPlanResponse {
  return {
    roots: [root],
    summary: { source_count: 2, total_size_bytes: 6 * 1024 * 1024 },
    validation: {
      passed: !blocked,
      issue_count: blocked ? 1 : 0,
      issues: blocked
        ? [{ source_id: sourceIds[0], display_name: "Learner's Dictionary" }]
        : [],
      warning_count: 1,
      warnings: [{ source_id: sourceIds[1], display_name: "Everyday Phrases" }],
    },
    sources: [
      {
        source_id: sourceIds[0],
        display_name: "Learner's Dictionary",
        total_size_bytes: 5 * 1024 * 1024,
        mdd_paths: [`${root}/learner.mdd`],
        warnings: [],
      },
      {
        source_id: sourceIds[1],
        display_name: "Everyday Phrases",
        total_size_bytes: 1024 * 1024,
        mdd_paths: [],
        warnings: ["no_mdd_resources"],
      },
    ],
  };
}

function createJob(status: Job["status"], overrides: Partial<Job> = {}): Job {
  const hasErrors = status === "failed" || status === "completed_with_errors";
  const finished = [
    "succeeded",
    "completed_with_errors",
    "failed",
    "cancelled",
  ].includes(status);
  return {
    job_id: "build001-example",
    status,
    created_at: "2026-01-15T12:00:00Z",
    started_at: status === "queued" ? null : "2026-01-15T12:00:01Z",
    completed_at: finished ? "2026-01-15T12:02:00Z" : null,
    request: { roots: [dictionaryRoot], source_ids: [...sourceIds] },
    roots: [dictionaryRoot],
    progress: {
      source_id: status === "queued" ? null : sourceIds[1],
      entry_count:
        status === "queued" ? 0 : status === "succeeded" ? 24000 : 12000,
      resource_count: status === "queued" ? 0 : 240,
      import_error_count: hasErrors ? 2 : 0,
      elapsed_seconds: status === "queued" ? 0 : 60,
      entries_per_second: status === "running" ? 200 : 0,
    },
    report: {
      summary: {
        compiled_source_count:
          status === "succeeded" ? 2 : status === "queued" ? 0 : 1,
        selected_source_count: 2,
      },
      skipped_sources: hasErrors
        ? [{ source_id: sourceIds[1], display_name: "Everyday Phrases" }]
        : [],
    },
    // The real panel maps this marker to safe, localized failure copy.
    error: status === "failed" ? "compile_failed" : null,
    ...overrides,
  };
}

type FixtureState = {
  root: string;
  plan: LocalDictionaryImportPlanResponse | null;
  selectedSourceIds: string[];
  jobs: Job[];
  busy: boolean;
  feedback: MessageDescriptor | null;
};

function createFixture(scenario: Scenario): FixtureState {
  const statuses: Partial<Record<Scenario, Job["status"]>> = {
    queued: "queued",
    running: "running",
    cancelling: "cancelling",
    cancelled: "cancelled",
    completed: "succeeded",
    partial: "completed_with_errors",
    failed: "failed",
    busy: "running",
    "refresh-failed": "succeeded",
  };
  const status = statuses[scenario];
  const hasPlan = !["capability-loading", "unavailable", "empty"].includes(
    scenario,
  );
  return {
    root: dictionaryRoot,
    plan: hasPlan
      ? createPlan(dictionaryRoot, scenario === "scan-blocked")
      : null,
    selectedSourceIds: hasPlan ? [...sourceIds] : [],
    jobs: status
      ? [
          createJob(status),
          ...(scenario === "busy"
            ? [
                createJob("failed", {
                  job_id: "build000-example",
                  created_at: "2026-01-14T12:00:00Z",
                }),
              ]
            : []),
        ]
      : [],
    busy: scenario === "busy",
    feedback:
      scenario === "refresh-failed"
        ? message("settings:web.dictionary.import.jobsLoadError")
        : scenario === "scan-blocked"
          ? message("settings:web.dictionary.import.blockingIssues", {
              count: 1,
            })
          : scenario === "cancelling"
            ? message("settings:web.dictionary.import.cancelRequested")
            : null,
  };
}

function queuedJob(current: FixtureState, original?: Job): Job {
  const roots = original?.roots ?? [current.root.trim() || dictionaryRoot];
  const request = original?.request ?? {
    roots,
    source_ids: [...current.selectedSourceIds],
  };
  return createJob("queued", {
    job_id: `build${String(current.jobs.length + 1).padStart(3, "0")}-example`,
    created_at: new Date(
      Date.UTC(2026, 0, 15, 12, 3, current.jobs.length),
    ).toISOString(),
    roots,
    request,
    retry_of_job_id: original?.job_id,
    report: {
      summary: {
        compiled_source_count: 0,
        selected_source_count: Array.isArray(request.source_ids)
          ? request.source_ids.length
          : 0,
      },
    },
  });
}

// Every transition is caused by a fixture interaction. There is no polling,
// transport, file access, shared mutable controller, or timed completion.
function DictionaryImportFixture({ scenario }: { scenario: Scenario }) {
  const { t, formatMessage } = useI18n();
  const [fixture, setFixture] = useState(() => createFixture(scenario));
  const loading = scenario === "capability-loading";
  const available = !loading && scenario !== "unavailable";

  const refresh = () => {
    setFixture((current) => {
      if (current.busy || !available) return current;
      const jobs = current.jobs.map((job): Job => {
        const status =
          job.status === "queued"
            ? "running"
            : job.status === "running"
              ? "succeeded"
              : job.status === "cancelling"
                ? "cancelled"
                : job.status;
        if (status === job.status) return job;
        const next = createJob(status, {
          job_id: job.job_id,
          created_at: job.created_at,
          roots: job.roots,
          request: job.request,
          retry_of_job_id: job.retry_of_job_id,
        });
        const selected = Array.isArray(job.request.source_ids)
          ? job.request.source_ids.length
          : 0;
        return {
          ...next,
          report: {
            summary: {
              selected_source_count: selected,
              compiled_source_count:
                status === "succeeded" ? selected : Math.min(1, selected),
            },
          },
        };
      });
      return {
        ...current,
        jobs,
        feedback: jobs.length
          ? message("settings:web.dictionary.import.jobsLoaded", {
              count: jobs.length,
            })
          : message("settings:web.dictionary.import.noJobs"),
      };
    });
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <DictionaryImportPanel
        title={t(
          available
            ? "settings:web.dictionary.import.serverTitle"
            : "settings:web.dictionary.import.customTitle",
        )}
        description={t(
          available
            ? "settings:web.dictionary.import.serverDescription"
            : "settings:web.dictionary.import.customDescription",
        )}
        capabilities={
          loading ? null : { ...capabilities, available, enabled: available }
        }
        capabilityLoading={loading}
        canShowBuilder={available}
        canUseServerImport={available}
        canUseDesktopLocalImport={false}
        isDesktopApp={false}
        desktopBackendIsLocal={false}
        root={fixture.root}
        rootPlaceholder={t(
          "settings:web.dictionary.import.serverRootPlaceholder",
        )}
        plan={fixture.plan}
        selectedSourceIds={fixture.selectedSourceIds}
        jobs={fixture.jobs}
        busy={fixture.busy}
        message={fixture.feedback ? formatMessage(fixture.feedback) : ""}
        unavailableMessage={t("settings:web.dictionary.import.unavailable")}
        onRootChange={(root) =>
          setFixture((current) => ({
            ...current,
            root,
            plan: null,
            selectedSourceIds: [],
            feedback: null,
          }))
        }
        onChooseRoot={() => {}}
        onScan={() =>
          setFixture((current) => {
            if (current.busy || !available) return current;
            return {
              ...current,
              plan: createPlan(current.root.trim() || dictionaryRoot),
              selectedSourceIds: [...sourceIds],
              feedback: message("settings:web.dictionary.import.sourcesFound", {
                count: 2,
              }),
            };
          })
        }
        onSelectionChange={(selectedSourceIds) =>
          setFixture((current) => ({ ...current, selectedSourceIds }))
        }
        onToggleSource={(sourceId) =>
          setFixture((current) => ({
            ...current,
            selectedSourceIds: current.selectedSourceIds.includes(sourceId)
              ? current.selectedSourceIds.filter((id) => id !== sourceId)
              : [...current.selectedSourceIds, sourceId],
          }))
        }
        onStart={() =>
          setFixture((current) => {
            if (
              current.busy ||
              !available ||
              !current.selectedSourceIds.length ||
              Number(current.plan?.validation?.issue_count) > 0
            )
              return current;
            return {
              ...current,
              jobs: [queuedJob(current), ...current.jobs],
              feedback: message("settings:web.dictionary.import.buildStarted"),
            };
          })
        }
        onRefresh={refresh}
        onCancel={(jobId) =>
          setFixture((current) => {
            if (current.busy) return current;
            return {
              ...current,
              jobs: current.jobs.map((job) =>
                job.job_id === jobId
                  ? {
                      ...job,
                      status:
                        job.status === "queued" ? "cancelled" : "cancelling",
                      progress: { ...job.progress, entries_per_second: 0 },
                    }
                  : job,
              ),
              feedback: message(
                "settings:web.dictionary.import.cancelRequested",
              ),
            };
          })
        }
        onRetry={(jobId) =>
          setFixture((current) => {
            const original = current.jobs.find((job) => job.job_id === jobId);
            if (current.busy || !original) return current;
            return {
              ...current,
              jobs: [queuedJob(current, original), ...current.jobs],
              feedback: message(
                "settings:web.dictionary.import.rebuildStarted",
              ),
            };
          })
        }
      />
      <div
        role="group"
        aria-label="Fixture controls"
        className="flex flex-wrap gap-2 border-t border-border pt-4"
      >
        <Button
          variant="outline"
          size="sm"
          onClick={() => setFixture(createFixture(scenario))}
        >
          Reset fixture
        </Button>
        {fixture.busy ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={() =>
              setFixture((current) => ({ ...current, busy: false }))
            }
          >
            Finish pending request
          </Button>
        ) : null}
      </div>
    </div>
  );
}

const meta = {
  title: "Patterns/Web/Dictionary Import",
  component: DictionaryImportFixture,
  parameters: {
    layout: "padded",
    docs: {
      description: {
        component:
          "The production import panel with local, per-mount data. Scan resolves the example validation issue; Build Selected and Rebuild add a queued job without removing previous work. Refresh advances queued → running → succeeded and cancelling → cancelled, or recovers a retained-job refresh failure. Busy controls stay locked until Finish pending request. Reset restores the selected story. No files or services are accessed.",
      },
    },
  },
  render: (args) => <DictionaryImportFixture key={args.scenario} {...args} />,
} satisfies Meta<typeof DictionaryImportFixture>;

export default meta;
type Story = StoryObj<typeof meta>;

export const CapabilityLoadingLight = {
  args: { scenario: "capability-loading" },
  parameters: { theme: "light" },
} satisfies Story;
export const CapabilityLoadingDark = {
  ...CapabilityLoadingLight,
  parameters: { theme: "dark" },
} satisfies Story;
export const CapabilityUnavailableLight = {
  args: { scenario: "unavailable" },
  parameters: { theme: "light" },
} satisfies Story;
export const CapabilityUnavailableDark = {
  ...CapabilityUnavailableLight,
  parameters: { theme: "dark" },
} satisfies Story;
export const EmptyJobsLight = {
  args: { scenario: "empty" },
  parameters: { theme: "light" },
} satisfies Story;
export const EmptyJobsDark = {
  ...EmptyJobsLight,
  parameters: { theme: "dark" },
} satisfies Story;
export const ScanWarningsLight = {
  args: { scenario: "scan-warnings" },
  parameters: { theme: "light" },
} satisfies Story;
export const ScanWarningsDark = {
  ...ScanWarningsLight,
  parameters: { theme: "dark" },
} satisfies Story;
export const ScanBlockedLight = {
  args: { scenario: "scan-blocked" },
  parameters: { theme: "light" },
} satisfies Story;
export const ScanBlockedDark = {
  ...ScanBlockedLight,
  parameters: { theme: "dark" },
} satisfies Story;
export const QueuedLight = {
  args: { scenario: "queued" },
  parameters: { theme: "light" },
} satisfies Story;
export const QueuedDark = {
  ...QueuedLight,
  parameters: { theme: "dark" },
} satisfies Story;
export const RunningProgressLight = {
  args: { scenario: "running" },
  parameters: { theme: "light" },
} satisfies Story;
export const RunningProgressDark = {
  ...RunningProgressLight,
  parameters: { theme: "dark" },
} satisfies Story;
export const CancellingLight = {
  args: { scenario: "cancelling" },
  parameters: { theme: "light" },
} satisfies Story;
export const CancellingDark = {
  ...CancellingLight,
  parameters: { theme: "dark" },
} satisfies Story;
export const CancelledLight = {
  args: { scenario: "cancelled" },
  parameters: { theme: "light" },
} satisfies Story;
export const CancelledDark = {
  ...CancelledLight,
  parameters: { theme: "dark" },
} satisfies Story;
export const CompletedLight = {
  args: { scenario: "completed" },
  parameters: { theme: "light" },
} satisfies Story;
export const CompletedDark = {
  ...CompletedLight,
  parameters: { theme: "dark" },
} satisfies Story;
export const CompletedWithErrorsLight = {
  args: { scenario: "partial" },
  parameters: { theme: "light" },
} satisfies Story;
export const CompletedWithErrorsDark = {
  ...CompletedWithErrorsLight,
  parameters: { theme: "dark" },
} satisfies Story;
export const FailedRebuildLight = {
  args: { scenario: "failed" },
  parameters: { theme: "light" },
} satisfies Story;
export const FailedRebuildDark = {
  ...FailedRebuildLight,
  parameters: { theme: "dark" },
} satisfies Story;
export const BusyControlsLight = {
  args: { scenario: "busy" },
  parameters: { theme: "light" },
} satisfies Story;
export const BusyControlsDark = {
  ...BusyControlsLight,
  parameters: { theme: "dark" },
} satisfies Story;
export const RefreshFailedWithRetainedJobsLight = {
  args: { scenario: "refresh-failed" },
  parameters: { theme: "light" },
} satisfies Story;
export const RefreshFailedWithRetainedJobsDark = {
  ...RefreshFailedWithRetainedJobsLight,
  parameters: { theme: "dark" },
} satisfies Story;
