import type {
  LocalDictionaryImportCapabilitiesResponse,
  LocalDictionaryImportJobResponse,
  LocalDictionaryImportPlanResponse,
  LocalDictionaryImportPlanSource,
} from "@lumoralingo/api";
import { FileUp, FolderOpen, RefreshCw } from "lucide-react";

import { SettingsRow } from "./SettingsControls";

const ACTIVE_DICTIONARY_IMPORT_STATUSES = new Set([
  "queued",
  "running",
  "cancelling",
]);

const TERMINAL_DICTIONARY_IMPORT_STATUSES = new Set([
  "succeeded",
  "completed_with_errors",
  "failed",
  "cancelled",
]);

const formatByteSize = (value?: number | null) => {
  const bytes = Number(value || 0);
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }
  const units = ["B", "KB", "MB", "GB", "TB"];
  let amount = bytes;
  let unitIndex = 0;
  while (amount >= 1024 && unitIndex < units.length - 1) {
    amount /= 1024;
    unitIndex += 1;
  }
  return `${amount >= 10 ? amount.toFixed(0) : amount.toFixed(1)} ${units[unitIndex]}`;
};

const getDictionaryImportStatusLabel = (
  status: LocalDictionaryImportJobResponse["status"],
) => {
  if (status === "completed_with_errors") return "Completed With Errors";
  return status
    .split("_")
    .map((piece) => piece.charAt(0).toUpperCase() + piece.slice(1))
    .join(" ");
};

const getDictionaryImportStatusClass = (
  status: LocalDictionaryImportJobResponse["status"],
) => {
  if (status === "succeeded") {
    return "border-status-success-fg/30 bg-status-success-fg/10 text-status-success-fg";
  }
  if (status === "failed" || status === "cancelled") {
    return "border-status-error-fg/30 bg-status-error-fg/10 text-status-error-fg";
  }
  if (status === "completed_with_errors") {
    return "border-status-warning-fg/30 bg-status-warning-fg/10 text-status-warning-fg";
  }
  return "border-action-primary-bg/30 bg-action-primary-bg/10 text-action-primary-bg";
};

const describeImportIssue = (issue: Record<string, unknown>) => {
  const type = String(issue.type || "issue").replace(/_/g, " ");
  const subject =
    typeof issue.display_name === "string"
      ? issue.display_name
      : typeof issue.source_id === "string"
        ? issue.source_id
        : typeof issue.root === "string"
          ? issue.root
          : "";
  return subject ? `${type}: ${subject}` : type;
};

const getImportJobFailureDetails = (
  job: LocalDictionaryImportJobResponse,
): string[] => {
  const details: string[] = [];
  if (job.error) {
    details.push(job.error);
  }
  const skipped = Array.isArray(job.report?.skipped_sources)
    ? job.report?.skipped_sources
    : [];
  for (const item of skipped) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const record = item as Record<string, unknown>;
    const name =
      typeof record.display_name === "string"
        ? record.display_name
        : typeof record.source_id === "string"
          ? record.source_id
          : "source";
    const reason =
      typeof record.reason === "string" ? record.reason : "build skipped";
    details.push(`${name}: ${reason}`);
  }
  return details;
};

type DictionaryImportPanelProps = {
  title: string;
  description: string;
  capabilities: LocalDictionaryImportCapabilitiesResponse | null;
  capabilityLoading: boolean;
  canShowBuilder: boolean;
  canUseServerImport: boolean;
  canUseDesktopLocalImport: boolean;
  isDesktopApp: boolean;
  desktopBackendIsLocal: boolean;
  root: string;
  rootPlaceholder: string;
  plan: LocalDictionaryImportPlanResponse | null;
  selectedSourceIds: string[];
  jobs: LocalDictionaryImportJobResponse[];
  busy: boolean;
  message: string;
  unavailableMessage: string;
  onRootChange: (value: string) => void;
  onChooseRoot: () => void | Promise<void>;
  onScan: () => void | Promise<void>;
  onSelectionChange: (sourceIds: string[]) => void;
  onToggleSource: (sourceId: string) => void;
  onStart: () => void | Promise<void>;
  onRefresh: () => void | Promise<void>;
  onCancel: (jobId: string) => void | Promise<void>;
  onRetry: (jobId: string) => void | Promise<void>;
};

export const DictionaryImportPanel = ({
  title: dictionaryImportRowTitle,
  description: dictionaryImportRowDescription,
  capabilities: dictionaryImportCapabilities,
  capabilityLoading: dictionaryImportCapabilityLoading,
  canShowBuilder: canShowDictionaryImportBuilder,
  canUseServerImport: canUseServerDictionaryImport,
  canUseDesktopLocalImport: canUseDesktopLocalDictionaryImport,
  isDesktopApp,
  desktopBackendIsLocal,
  root: dictionaryImportRoot,
  rootPlaceholder: dictionaryImportRootPlaceholder,
  plan: dictionaryImportPlan,
  selectedSourceIds: selectedImportSourceIds,
  jobs: dictionaryImportJobs,
  busy: dictionaryImportBusy,
  message: dictionaryImportMessage,
  unavailableMessage: dictionaryImportUnavailableMessage,
  onRootChange,
  onChooseRoot: handleChooseDictionaryImportRoot,
  onScan: handlePlanDictionaryImport,
  onSelectionChange: setSelectedImportSourceIds,
  onToggleSource: toggleImportPlanSource,
  onStart: handleStartDictionaryImportJob,
  onRefresh: refreshDictionaryImportJobs,
  onCancel: handleCancelDictionaryImportJob,
  onRetry: handleRetryDictionaryImportJob,
}: DictionaryImportPanelProps) => {
  const dictionaryImportPlanSources = Array.isArray(
    dictionaryImportPlan?.sources,
  )
    ? dictionaryImportPlan.sources
    : [];
  const dictionaryImportPlanIssues = Array.isArray(
    dictionaryImportPlan?.validation?.issues,
  )
    ? dictionaryImportPlan.validation.issues
    : [];
  const dictionaryImportPlanWarnings = Array.isArray(
    dictionaryImportPlan?.validation?.warnings,
  )
    ? dictionaryImportPlan.validation.warnings
    : [];
  const hasBlockingDictionaryImportIssues =
    Number(dictionaryImportPlan?.validation?.issue_count || 0) > 0;
  const sortedDictionaryImportJobs = [...dictionaryImportJobs].sort((a, b) =>
    String(b.created_at || "").localeCompare(String(a.created_at || "")),
  );

  return (
    <SettingsRow
      title={dictionaryImportRowTitle}
      description={dictionaryImportRowDescription}
      contentMode="full"
    >
      <div className="w-full space-y-4">
        {!canShowDictionaryImportBuilder ? (
          <div className="rounded-lg border border-border bg-surface-raised/30 px-3 py-3 text-sm text-text-muted">
            <div className="text-text-primary">
              {dictionaryImportCapabilityLoading
                ? "Checking dictionary import capability..."
                : dictionaryImportUnavailableMessage}
            </div>
            <div className="mt-2 leading-relaxed">
              {isDesktopApp && !desktopBackendIsLocal
                ? "This Desktop session is connected to a remote backend. Local paths on this computer are not readable by that backend. Put dictionary files on the server-side allowed roots, or switch Desktop back to local mode."
                : "Custom dictionary builds run only in Desktop local mode or on a self-hosted dictionary service with local import enabled. This client can still enable and query registered runtime dictionary sources."}
            </div>
            {dictionaryImportCapabilities?.reason_code ? (
              <div className="mt-2 font-mono text-xs text-text-muted">
                {dictionaryImportCapabilities.reason_code}
              </div>
            ) : null}
          </div>
        ) : null}

        {canShowDictionaryImportBuilder ? (
          <>
            {canUseServerDictionaryImport ? (
              <div className="rounded-lg border border-border bg-surface-raised/30 px-3 py-3 text-xs text-text-muted">
                <div className="text-sm text-text-primary">
                  Server-side import is enabled
                </div>
                <div className="mt-1 leading-relaxed">
                  Paths are resolved on the dictionary service host. Leave the
                  field empty to scan configured server roots, or enter a path
                  under an allowed root.
                </div>
                {dictionaryImportCapabilities?.allowed_roots.length ? (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {dictionaryImportCapabilities.allowed_roots.map((root) => (
                      <span
                        key={root}
                        className="rounded-md border border-border bg-surface-raised px-2 py-1 font-mono"
                      >
                        {root}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="text"
                value={dictionaryImportRoot}
                onChange={(event) => onRootChange(event.target.value)}
                placeholder={dictionaryImportRootPlaceholder}
                className="min-h-10 flex-1 rounded-lg border border-border bg-surface-raised px-3 text-sm text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-action-primary-bg/60 focus:ring-2 focus:ring-action-primary-bg/20"
              />
              <div className="flex gap-2">
                {canUseDesktopLocalDictionaryImport ? (
                  <button
                    type="button"
                    onClick={() => {
                      void handleChooseDictionaryImportRoot();
                    }}
                    className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-border bg-surface-raised px-3 text-sm font-medium text-text-primary transition hover:bg-surface-card"
                  >
                    <FolderOpen className="h-4 w-4" />
                    Choose
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => {
                    void handlePlanDictionaryImport();
                  }}
                  disabled={
                    dictionaryImportBusy || dictionaryImportCapabilityLoading
                  }
                  className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-action-primary-bg/30 bg-action-primary-bg px-3 text-sm font-medium text-text-inverse transition hover:bg-action-primary-bg/90 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <FileUp className="h-4 w-4" />
                  Scan
                </button>
              </div>
            </div>

            {dictionaryImportPlan ? (
              <div className="rounded-lg border border-border bg-surface-raised/30">
                <div className="flex flex-col gap-3 border-b border-border px-3 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="text-sm text-text-primary">
                    {dictionaryImportPlanSources.length} source
                    {dictionaryImportPlanSources.length === 1 ? "" : "s"} -{" "}
                    {formatByteSize(
                      dictionaryImportPlan.summary?.total_size_bytes,
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedImportSourceIds(
                          dictionaryImportPlanSources.map(
                            (source) => source.source_id,
                          ),
                        )
                      }
                      disabled={dictionaryImportPlanSources.length === 0}
                      className="rounded-md border border-border px-2.5 py-1 text-xs text-text-muted transition-colors hover:bg-surface-card hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      Select All
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedImportSourceIds([])}
                      disabled={selectedImportSourceIds.length === 0}
                      className="rounded-md border border-border px-2.5 py-1 text-xs text-text-muted transition-colors hover:bg-surface-card hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      Clear
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void handleStartDictionaryImportJob();
                      }}
                      disabled={
                        dictionaryImportBusy ||
                        dictionaryImportCapabilityLoading ||
                        hasBlockingDictionaryImportIssues ||
                        selectedImportSourceIds.length === 0
                      }
                      className="rounded-md border border-action-primary-bg/30 bg-action-primary-bg/10 px-2.5 py-1 text-xs text-action-primary-bg transition-colors hover:bg-action-primary-bg/15 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      Build Selected
                    </button>
                  </div>
                </div>

                {dictionaryImportPlanIssues.length > 0 ? (
                  <div className="space-y-1 border-b border-border px-3 py-2 text-xs text-status-error-fg">
                    {dictionaryImportPlanIssues
                      .slice(0, 4)
                      .map((issue, index) => (
                        <div key={`${describeImportIssue(issue)}-${index}`}>
                          {describeImportIssue(issue)}
                        </div>
                      ))}
                  </div>
                ) : null}

                {dictionaryImportPlanWarnings.length > 0 ? (
                  <div className="space-y-1 border-b border-border px-3 py-2 text-xs text-status-warning-fg">
                    {dictionaryImportPlanWarnings
                      .slice(0, 4)
                      .map((warning, index) => (
                        <div key={`${describeImportIssue(warning)}-${index}`}>
                          {describeImportIssue(warning)}
                        </div>
                      ))}
                  </div>
                ) : null}

                {dictionaryImportPlanSources.length === 0 ? (
                  <div className="px-3 py-3 text-sm text-text-muted">
                    No dictionary sources were discovered.
                  </div>
                ) : (
                  <div className="max-h-64 overflow-y-auto divide-y divide-border">
                    {dictionaryImportPlanSources.map(
                      (source: LocalDictionaryImportPlanSource) => {
                        const selected = selectedImportSourceIds.includes(
                          source.source_id,
                        );
                        return (
                          <label
                            key={source.source_id}
                            className="flex cursor-pointer items-start gap-3 px-3 py-2.5 transition-colors hover:bg-surface-card/60"
                          >
                            <input
                              type="checkbox"
                              checked={selected}
                              onChange={() =>
                                toggleImportPlanSource(source.source_id)
                              }
                              className="mt-1 h-4 w-4 rounded border-border text-action-primary-bg focus:ring-action-primary-bg"
                            />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-sm text-text-primary">
                                {source.display_name}
                              </span>
                              <span className="mt-0.5 flex flex-wrap gap-x-2 gap-y-1 text-xs text-text-muted">
                                <span>{source.source_id}</span>
                                <span>
                                  {formatByteSize(source.total_size_bytes)}
                                </span>
                                {source.mdd_paths?.length ? (
                                  <span>{source.mdd_paths.length} MDD</span>
                                ) : (
                                  <span>No MDD</span>
                                )}
                                {source.warnings?.length ? (
                                  <span>{source.warnings.join(", ")}</span>
                                ) : null}
                              </span>
                            </span>
                          </label>
                        );
                      },
                    )}
                  </div>
                )}
              </div>
            ) : null}

            <div className="rounded-lg border border-border bg-surface-raised/30">
              <div className="flex items-center justify-between gap-3 border-b border-border px-3 py-3">
                <div className="text-sm text-text-primary">Build Jobs</div>
                <button
                  type="button"
                  onClick={() => {
                    void refreshDictionaryImportJobs();
                  }}
                  disabled={
                    dictionaryImportBusy || dictionaryImportCapabilityLoading
                  }
                  className="inline-flex h-8 items-center justify-center gap-2 rounded-md border border-border bg-surface-raised px-2.5 text-xs text-text-primary transition hover:bg-surface-card disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${
                      dictionaryImportBusy ? "animate-spin" : ""
                    }`}
                  />
                  Refresh
                </button>
              </div>

              {sortedDictionaryImportJobs.length === 0 ? (
                <div className="px-3 py-3 text-sm text-text-muted">
                  No build jobs yet.
                </div>
              ) : (
                <div className="max-h-80 overflow-y-auto divide-y divide-border">
                  {sortedDictionaryImportJobs.slice(0, 8).map((job) => {
                    const isActive = ACTIVE_DICTIONARY_IMPORT_STATUSES.has(
                      job.status,
                    );
                    const isTerminal = TERMINAL_DICTIONARY_IMPORT_STATUSES.has(
                      job.status,
                    );
                    const failureDetails = getImportJobFailureDetails(job);
                    const summary =
                      job.report?.summary &&
                      typeof job.report.summary === "object"
                        ? (job.report.summary as Record<string, unknown>)
                        : null;
                    const compiledCount = Number(
                      summary?.compiled_source_count || 0,
                    );
                    const selectedCount = Number(
                      summary?.selected_source_count || 0,
                    );

                    return (
                      <div key={job.job_id} className="px-3 py-3">
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`rounded-full border px-2 py-0.5 text-xs ${getDictionaryImportStatusClass(job.status)}`}
                              >
                                {getDictionaryImportStatusLabel(job.status)}
                              </span>
                              <span className="font-mono text-xs text-text-muted">
                                {job.job_id.slice(0, 8)}
                              </span>
                              {job.retry_of_job_id ? (
                                <span className="text-xs text-text-muted">
                                  rebuild of {job.retry_of_job_id.slice(0, 8)}
                                </span>
                              ) : null}
                            </div>
                            <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-text-muted">
                              {job.progress.source_id ? (
                                <span>{job.progress.source_id}</span>
                              ) : null}
                              <span>
                                {job.progress.entry_count.toLocaleString()}{" "}
                                entries
                              </span>
                              <span>
                                {job.progress.resource_count.toLocaleString()}{" "}
                                resources
                              </span>
                              <span>
                                {job.progress.import_error_count.toLocaleString()}{" "}
                                errors
                              </span>
                              {job.progress.entries_per_second > 0 ? (
                                <span>
                                  {job.progress.entries_per_second.toFixed(1)}
                                  /s
                                </span>
                              ) : null}
                              {selectedCount > 0 ? (
                                <span>
                                  {compiledCount}/{selectedCount} sources
                                </span>
                              ) : null}
                            </div>
                          </div>
                          <div className="flex shrink-0 gap-2">
                            {isActive ? (
                              <button
                                type="button"
                                onClick={() => {
                                  void handleCancelDictionaryImportJob(
                                    job.job_id,
                                  );
                                }}
                                disabled={dictionaryImportBusy}
                                className="rounded-md border border-status-error-fg/30 px-2.5 py-1 text-xs text-status-error-fg transition-colors hover:bg-status-error-fg/10 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                Cancel
                              </button>
                            ) : null}
                            {isTerminal ? (
                              <button
                                type="button"
                                onClick={() => {
                                  void handleRetryDictionaryImportJob(
                                    job.job_id,
                                  );
                                }}
                                disabled={dictionaryImportBusy}
                                className="rounded-md border border-border px-2.5 py-1 text-xs text-text-muted transition-colors hover:bg-surface-card hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                Rebuild
                              </button>
                            ) : null}
                          </div>
                        </div>

                        {failureDetails.length > 0 ? (
                          <div className="mt-2 space-y-1 rounded-md border border-status-error-fg/20 bg-status-error-fg/5 px-2.5 py-2 text-xs text-status-error-fg">
                            {failureDetails.slice(0, 4).map((detail) => (
                              <div key={detail}>{detail}</div>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        ) : null}

        {dictionaryImportMessage ? (
          <div className="text-xs text-action-primary-bg">
            {dictionaryImportMessage}
          </div>
        ) : null}
      </div>
    </SettingsRow>
  );
};
