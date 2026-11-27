import { useCallback, useEffect, useRef, useState } from "react";
import { Keyboard, Platform } from "react-native";
import { authService, podcastApi } from "@lumoralingo/api";
import { message, type MessageDescriptor } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  getPodcastImportIssueLabel,
  getPodcastImportIssueMessage,
} from "@lumoralingo/shared";
import { podcastActivity } from "@lumoralingo/shared/current-activity";
import {
  getDocumentAsync,
  type DocumentPickerAsset,
} from "expo-document-picker";
import { deleteAsync } from "expo-file-system/legacy";

import type { NativeAlertOptions } from "../../components/ui/nativeDialog";
import { showNativeNotice } from "../../components/ui/nativeNotice";
import { nativeMultipartFetch } from "../../lib/nativeMultipartFetch";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
  type MobileActionFailureFallback,
} from "../../utils/mobileActionFailure";
import {
  performPodcastSubscriptionImport,
  PODCAST_SUBSCRIPTION_IMPORT_FAILED_FEEDBACK,
  PODCAST_SUBSCRIPTION_IMPORT_INTERRUPTED_FEEDBACK,
  PODCAST_SUBSCRIPTION_REFRESH_AFTER_IMPORT_NOTICE,
  type PodcastSubscriptionImportReport,
} from "./podcastSubscriptionImportFlow";

const subscriptionFileTypes = new Set([
  "text/xml",
  "application/xml",
  "text/x-opml",
  "text/x-opml+xml",
  "application/x-opml+xml",
]);

type ImportAlert = Pick<NativeAlertOptions, "scrollableDetails"> & {
  title: MessageDescriptor;
  message: NonNullable<NativeAlertOptions["message"]>;
};

const NATIVE_ALERT_DETAIL_LIMIT = 2;

export type PodcastSubscriptionImportResult =
  | { kind: "report"; report: PodcastSubscriptionImportReport }
  | { kind: "alert"; alert: ImportAlert };

type ImportState = { runtimeCurrent: () => boolean } & (
  | { phase: "picking" | "importing" }
  | { phase: "reported"; result: PodcastSubscriptionImportResult }
);

const chooseSubscriptionFileFeedback = {
  title: message("podcast:import.chooseFile"),
  message: message("podcast:import.fileFilter"),
};

export function usePodcastSubscriptionFileImport({
  enabled,
  refreshLibrary,
  refreshPlaylists,
  presentation = "library",
  onImported,
}: {
  enabled: boolean;
  refreshLibrary: () => Promise<{ error?: unknown } | void>;
  refreshPlaylists?: () => Promise<unknown>;
  presentation?: "library" | "onboarding";
  onImported?: () => void;
}) {
  const { formatter, formatMessage, t } = useI18n();
  const [state, setState] = useState<ImportState | null>(null);
  const mounted = useRef(false);
  const inFlight = useRef<(() => boolean) | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const start = useCallback(async () => {
    if (!enabled || inFlight.current?.()) return;
    const runtimeCurrent = authService.captureRuntimeGuard();
    const isCurrent = () => mounted.current && runtimeCurrent();
    inFlight.current = isCurrent;
    setState({ phase: "picking", runtimeCurrent });

    const showResult = (result: PodcastSubscriptionImportResult) =>
      setState({ phase: "reported", runtimeCurrent, result });
    const showWarning = (alert: ImportAlert) => {
      if (presentation === "onboarding") showResult({ kind: "alert", alert });
      else showNativeNotice({ ...alert, tone: "warning" });
    };
    const showFailure = (
      failure: unknown,
      fallback: MobileActionFailureFallback,
    ) => {
      const { titleDescriptor, messageDescriptor } =
        getMobileActionFailureFeedback(failure, fallback, {
          operation: "podcast.subscriptions.import",
        });
      showWarning({ title: titleDescriptor, message: messageDescriptor });
    };

    let asset: DocumentPickerAsset | undefined;
    try {
      Keyboard.dismiss();
      // Some file providers assign .opml a generic MIME type. Validate the
      // selection here so Files and Documents can both make it selectable.
      const selection = await getDocumentAsync({
        type: "*/*",
        copyToCacheDirectory: true,
        multiple: false,
      });
      asset = selection.canceled ? undefined : selection.assets[0];
      if (!asset?.uri || !isCurrent()) return;
      if (
        !/\.(opml|xml)$/i.test(asset.name.trim()) &&
        !subscriptionFileTypes.has(asset.mimeType ?? "")
      ) {
        showWarning(chooseSubscriptionFileFeedback);
        return;
      }

      setState({ phase: "importing", runtimeCurrent });
      const outcome = await performPodcastSubscriptionImport({
        asset,
        importFile: (uri, name) =>
          podcastApi.importOPMLFromFile(
            uri,
            name,
            Platform.OS === "web" ? undefined : nativeMultipartFetch,
          ),
        refreshLibrary: async () => {
          if (isCurrent()) return refreshLibrary();
        },
        refreshPlaylists: async () => {
          if (isCurrent()) await refreshPlaylists?.();
        },
      });
      if (!isCurrent()) return;
      if (outcome.status === "failed") {
        showFailure(
          outcome.failure,
          PODCAST_SUBSCRIPTION_IMPORT_FAILED_FEEDBACK,
        );
        return;
      }

      const { report } = outcome;
      if (!report.total) {
        showWarning(chooseSubscriptionFileFeedback);
        return;
      }
      podcastActivity.subscriptionsImported({
        sourceId: "mobile:podcast-opml",
        resource: {
          type: "podcast_subscription_collection",
          id: "subscriptions",
          title: t("podcast:import.importingA11y"),
        },
        imported: report.imported,
        skipped: report.skipped,
        failed: report.failed,
        total: report.total,
      });
      if (report.imported > 0) onImported?.();
      if (presentation === "library" && report.failed > 0) {
        showResult({ kind: "report", report });
      } else if (report.failed > 0) {
        const summary = message("podcast:import.partialAlertMessage", {
          imported: formatter.formatNumber(report.imported),
          failed: formatter.formatNumber(report.failed),
        });
        const details = (report.errors ?? [])
          .slice(0, report.failed)
          .map(({ title, error }) => {
            const name = getPodcastImportIssueLabel(
              title,
              t("podcast:import.issueLabel"),
            );
            return `${name} · ${getPodcastImportIssueMessage(error, t, "short")}`;
          });
        const missingDetails = report.failed - details.length;
        if (details.length && missingDetails > 0) {
          details.push(
            t("podcast:import.partialAlertMissingDetails", {
              formattedCount: formatter.formatNumber(missingDetails),
            }),
          );
        }
        const title = message("podcast:transfer.importTitle");
        if (details.length > NATIVE_ALERT_DETAIL_LIMIT) {
          showWarning({
            title,
            message: summary,
            scrollableDetails: {
              actionLabel: message("podcast:import.viewFailedDetails"),
              title: message("podcast:import.resultsTitle"),
              content: details.join("\n"),
            },
          });
        } else {
          showWarning({
            title,
            message: details.length
              ? `${formatMessage(summary)}\n\n${details.join("\n")}`
              : summary,
          });
        }
      } else if (!outcome.refreshFailure) {
        const addedSubscriptions = report.imported > 0;
        const count = addedSubscriptions ? report.imported : report.skipped;
        showNativeNotice({
          message: message(
            addedSubscriptions
              ? "podcast:import.importedCount"
              : "podcast:import.existingCount",
            { count, formattedCount: formatter.formatNumber(count) },
          ),
          tone: addedSubscriptions ? "success" : "info",
          showIcon: addedSubscriptions,
        });
      }

      if (report.failed > 0) {
        reportMobileActionFailure(
          { code: "podcast_import_partial_failure" },
          { operation: "podcast.subscriptions.import", severity: "warning" },
        );
      }
      if (outcome.refreshFailure) {
        reportMobileActionFailure(outcome.refreshFailure, {
          operation: "podcast.subscriptions.refresh_after_import",
          severity: "warning",
        });
        showNativeNotice(PODCAST_SUBSCRIPTION_REFRESH_AFTER_IMPORT_NOTICE);
      }
    } catch (error) {
      if (!isCurrent()) return;
      showFailure(error, PODCAST_SUBSCRIPTION_IMPORT_INTERRUPTED_FEEDBACK);
    } finally {
      if (asset?.uri?.startsWith("file://")) {
        void deleteAsync(asset.uri, { idempotent: true }).catch(
          () => undefined,
        );
      }
      if (inFlight.current === isCurrent) {
        inFlight.current = null;
        if (isCurrent()) {
          setState((current) =>
            current?.phase === "reported" ? current : null,
          );
        }
      }
    }
  }, [
    enabled,
    formatter,
    formatMessage,
    onImported,
    presentation,
    refreshLibrary,
    refreshPlaylists,
    t,
  ]);

  const current = state?.runtimeCurrent() ? state : null;
  const closeResult = useCallback(() => {
    setState((previous) => (previous?.phase === "reported" ? null : previous));
  }, []);
  return {
    start,
    pending: current?.phase === "picking" || current?.phase === "importing",
    importing: current?.phase === "importing",
    result: current?.phase === "reported" ? current.result : null,
    closeResult,
  };
}
