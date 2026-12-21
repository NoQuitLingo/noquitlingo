import { playMobileHaptic } from "../../../lib/mobileHaptics";
import {
  message as describeMessage,
  type I18nRuntime,
  type LocaleFormatter,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "expo-router";
import {
  ApiError,
  isUsageErrorCode,
  type LibraryCollectionAIApplyResponse,
  type LibraryCollectionAIPendingPreviewResponse,
  type LibraryCollectionAIPreviewResponse,
  type LocalSourceLibrarySource,
  sourcesApi,
} from "@lumoralingo/api";
import {
  MAX_AI_PREVIEW_BOOKS,
  getActionFailureFeedback,
  libraryCollectionOrganizerTitle,
  libraryCollectionPreviewContext,
  hasConfirmedIntentScheme,
  itemCountForSource,
  pendingItemCount,
  pendingItemIdsFromPreview,
} from "@lumoralingo/shared";

import { mobileRoutes } from "../../../navigation/routes";
import { useAiFeaturePermission } from "../../ai-consent/useAiPermissions";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../../utils/mobileActionFailure";
import {
  LibraryCollectionOrganizerSurface,
  type LibraryCollectionOrganizerError,
  type LibraryCollectionOrganizerSurfaceState,
  type LibraryCollectionOrganizerTrigger,
} from "./LibraryCollectionOrganizerSurface";

type OrganizerMode = "initial" | "pending";
type OrganizerStep =
  | "prompt"
  | "loading"
  | "initial-preview"
  | "pending-preview"
  | "applying"
  | "pending-error";

type OrganizerClient = Pick<
  typeof sourcesApi,
  | "applyLibraryCollectionAI"
  | "applyPendingLibraryCollectionAI"
  | "previewLibraryCollectionAI"
  | "previewPendingLibraryCollectionAI"
>;

type LibraryCollectionOrganizerProps = {
  client?: OrganizerClient;
  onApplied: (message: string) => Promise<void> | void;
  source: LocalSourceLibrarySource;
};

const isAbortError = (error: unknown) =>
  error instanceof Error && error.name === "AbortError";

const organizerError = (
  error: unknown,
  operation: string,
  t: I18nRuntime["t"],
  formatMessage: I18nRuntime["formatMessage"],
): LibraryCollectionOrganizerError => {
  const status = error instanceof ApiError ? error.status : null;
  reportMobileActionFailure(error, {
    operation,
    severity: status === 409 ? "warning" : "error",
  });

  if (error instanceof ApiError && isUsageErrorCode(error.code)) {
    return {
      message: formatMessage(getActionFailureFeedback(error).messageDescriptor),
      openSettings: false,
    };
  }
  if (status === 409) {
    return {
      message: t("sources:organizer.errors.mobileConflict"),
      openSettings: false,
    };
  }
  if (status === 503) {
    return {
      message: t("sources:organizer.errors.mobileService"),
      openSettings: true,
    };
  }
  if (status === 413) {
    return {
      message: t("sources:organizer.errors.mobileTooLarge"),
      openSettings: false,
    };
  }

  return {
    message: formatMessage(
      getMobileActionFailureFeedback(error, {
        titleDescriptor: describeMessage(
          "sources:organizer.errors.mobileTitle",
        ),
        messageDescriptor: describeMessage(
          "sources:organizer.errors.mobileMessage",
        ),
      }).messageDescriptor,
    ),
    openSettings: false,
  };
};

const appliedMessage = (
  response: LibraryCollectionAIApplyResponse,
  reviewedCount: number,
  kind: "initial" | "pending",
  t: I18nRuntime["t"],
  formatter: LocaleFormatter,
) => {
  const unclassifiedCount = response.unclassified_item_count;
  const reviewed = t(
    kind === "initial"
      ? "sources:organizer.counts.collection"
      : "sources:organizer.counts.newBook",
    {
      count: reviewedCount,
      formattedCount: formatter.formatNumber(reviewedCount),
    },
  );
  const unclassified = t("sources:organizer.counts.book", {
    count: unclassifiedCount,
    formattedCount: formatter.formatNumber(unclassifiedCount),
  });
  return t(
    kind === "initial"
      ? "sources:organizer.appliedInitial"
      : "sources:organizer.appliedPending",
    {
      count: unclassifiedCount,
      collections: reviewed,
      reviewed,
      unclassified,
    },
  );
};

export function LibraryCollectionOrganizer(
  props: LibraryCollectionOrganizerProps,
) {
  return <SourceCollectionOrganizer key={props.source.source_id} {...props} />;
}

function SourceCollectionOrganizer({
  client = sourcesApi,
  onApplied,
  source,
}: LibraryCollectionOrganizerProps) {
  const { canUse, request } = useAiFeaturePermission("library");
  const { formatMessage, formatter, t } = useI18n();
  const router = useRouter();

  const requestControllerRef = useRef<AbortController | null>(null);
  const previousPreviewRef = useRef<LibraryCollectionAIPreviewResponse | null>(
    null,
  );
  const [visible, setVisible] = useState(false);
  const [mode, setMode] = useState<OrganizerMode>("initial");
  const [step, setStep] = useState<OrganizerStep>("prompt");
  const [instruction, setInstruction] = useState("");
  const [error, setError] = useState<LibraryCollectionOrganizerError | null>(
    null,
  );
  const [initialPreview, setInitialPreview] =
    useState<LibraryCollectionAIPreviewResponse | null>(null);
  const [pendingPreview, setPendingPreview] =
    useState<LibraryCollectionAIPendingPreviewResponse | null>(null);

  useEffect(
    () => () => {
      requestControllerRef.current?.abort();
    },
    [],
  );

  const itemCount = itemCountForSource(source);
  const hasIntentScheme = hasConfirmedIntentScheme(source);
  const pendingCount = pendingItemCount(source);
  const pendingModeAvailable = pendingCount > 0;
  const initialPreviewTooLarge = itemCount > MAX_AI_PREVIEW_BOOKS;
  const normalizedInstruction = instruction.trim();

  const triggerLabel = pendingModeAvailable
    ? t("sources:organizer.trigger.reviewNew", {
        formattedCount: formatter.formatNumber(pendingCount),
      })
    : hasIntentScheme
      ? t("sources:organizer.trigger.reorganize")
      : t("sources:organizer.trigger.organize");
  const dialogTitle = libraryCollectionOrganizerTitle(
    source.source_type,
    mode === "pending" ? "pending" : hasIntentScheme ? "reorganize" : "initial",
    t,
  );

  const beginRequest = () => {
    requestControllerRef.current?.abort();
    const controller = new AbortController();
    requestControllerRef.current = controller;
    return controller;
  };

  const closeDialog = () => {
    if (step === "applying") return;
    previousPreviewRef.current = null;
    requestControllerRef.current?.abort();
    requestControllerRef.current = null;
    setVisible(false);
    setStep("prompt");
    setError(null);
    setInitialPreview(null);
    setPendingPreview(null);
  };

  const finishSuccessfully = async (message: string) => {
    previousPreviewRef.current = null;
    playMobileHaptic("confirm");
    requestControllerRef.current = null;
    setVisible(false);
    setStep("prompt");
    setError(null);
    setInitialPreview(null);
    setPendingPreview(null);
    await onApplied(message);
  };

  const runInitialPreview = async () => {
    if (!normalizedInstruction || initialPreviewTooLarge) return;
    const controller = beginRequest();
    setError(null);
    setInitialPreview(null);
    setStep("loading");
    try {
      if (!(await request()) || controller.signal.aborted || !canUse()) {
        if (!controller.signal.aborted) setStep("prompt");
        return;
      }
      const preview = await client.previewLibraryCollectionAI(
        {
          source_id: source.source_id,
          instruction: normalizedInstruction,
          ...(previousPreviewRef.current
            ? {
                previous_preview: libraryCollectionPreviewContext(
                  previousPreviewRef.current,
                ),
              }
            : {}),
        },
        controller.signal,
        canUse,
      );
      if (controller.signal.aborted || !canUse()) return;
      previousPreviewRef.current = preview;
      setInitialPreview(preview);
      setStep("initial-preview");
    } catch (requestError) {
      if (controller.signal.aborted || isAbortError(requestError)) return;

      setError(
        organizerError(
          requestError,
          "sources.collection_ai.preview_initial",
          t,
          formatMessage,
        ),
      );
      setStep("prompt");
    } finally {
      if (requestControllerRef.current === controller) {
        requestControllerRef.current = null;
      }
    }
  };

  const runPendingPreview = async () => {
    const controller = beginRequest();
    setError(null);
    setPendingPreview(null);
    setStep("loading");
    try {
      if (!(await request()) || controller.signal.aborted || !canUse()) {
        if (!controller.signal.aborted) closeDialog();
        return;
      }
      const preview = await client.previewPendingLibraryCollectionAI(
        { source_id: source.source_id },
        controller.signal,
        canUse,
      );
      if (controller.signal.aborted || !canUse()) return;
      setPendingPreview(preview);
      setStep("pending-preview");
    } catch (requestError) {
      if (controller.signal.aborted || isAbortError(requestError)) return;

      setError(
        organizerError(
          requestError,
          "sources.collection_ai.preview_pending",
          t,
          formatMessage,
        ),
      );
      setStep("pending-error");
    } finally {
      if (requestControllerRef.current === controller) {
        requestControllerRef.current = null;
      }
    }
  };

  const openOrganizer = () => {
    previousPreviewRef.current = null;
    setVisible(true);
    setError(null);
    setInitialPreview(null);
    setPendingPreview(null);
    if (pendingModeAvailable) {
      setMode("pending");
      void runPendingPreview();
      return;
    }
    setMode("initial");
    setStep("prompt");
  };

  const applyInitialPreview = async () => {
    if (
      !canUse() ||
      !initialPreview ||
      (initialPreview.collections ?? []).length === 0
    ) {
      return;
    }
    const controller = beginRequest();
    setError(null);
    setStep("applying");
    try {
      const response = await client.applyLibraryCollectionAI(
        {
          source_id: initialPreview.source_id,
          instruction: initialPreview.instruction,
          inventory_fingerprint: initialPreview.inventory_fingerprint,
          collections: (initialPreview.collections ?? []).map((collection) => ({
            title: collection.title,
            summary: collection.summary,
            item_ids: collection.item_ids ?? [],
          })),
        },
        controller.signal,
        canUse,
      );
      if (controller.signal.aborted || !canUse()) return;
      await finishSuccessfully(
        appliedMessage(
          response,
          response.collections?.length ?? 0,
          "initial",
          t,
          formatter,
        ),
      );
    } catch (requestError) {
      if (controller.signal.aborted || isAbortError(requestError)) return;

      setError(
        organizerError(
          requestError,
          "sources.collection_ai.apply_initial",
          t,
          formatMessage,
        ),
      );
      setInitialPreview(null);
      setStep("prompt");
    } finally {
      if (requestControllerRef.current === controller) {
        requestControllerRef.current = null;
      }
    }
  };

  const applyPendingPreview = async () => {
    if (!canUse() || !pendingPreview) return;
    const pendingItemIds = pendingItemIdsFromPreview(pendingPreview);
    if (pendingItemIds.length === 0) return;
    const controller = beginRequest();
    setError(null);
    setStep("applying");
    try {
      const response = await client.applyPendingLibraryCollectionAI(
        {
          source_id: pendingPreview.source_id,
          inventory_fingerprint: pendingPreview.inventory_fingerprint,
          collection_fingerprint: pendingPreview.collection_fingerprint,
          pending_item_ids: pendingItemIds,
          existing_assignments: (pendingPreview.existing_collections ?? []).map(
            (collection) => ({
              collection_key: collection.collection_key,
              item_ids: collection.item_ids ?? [],
            }),
          ),
          proposed_collections: (pendingPreview.proposed_collections ?? []).map(
            (collection) => ({
              title: collection.title,
              summary: collection.summary,
              item_ids: collection.item_ids ?? [],
            }),
          ),
        },
        controller.signal,
        canUse,
      );
      if (controller.signal.aborted || !canUse()) return;
      await finishSuccessfully(
        appliedMessage(
          response,
          pendingPreview.pending_item_count,
          "pending",
          t,
          formatter,
        ),
      );
    } catch (requestError) {
      if (controller.signal.aborted || isAbortError(requestError)) return;

      setError(
        organizerError(
          requestError,
          "sources.collection_ai.apply_pending",
          t,
          formatMessage,
        ),
      );
      setPendingPreview(null);
      setStep("pending-error");
    } finally {
      if (requestControllerRef.current === controller) {
        requestControllerRef.current = null;
      }
    }
  };

  const editInstruction = () => {
    setError(null);
    setInitialPreview(null);
    setStep("prompt");
  };

  const openSettings = () => {
    closeDialog();
    router.push(mobileRoutes.tabSettings() as never);
  };

  const promptState: LibraryCollectionOrganizerSurfaceState = {
    phase: "prompt",
    title: dialogTitle,
    instruction,
    error,
    previewDisabled: !normalizedInstruction || initialPreviewTooLarge,
  };

  const surfaceState = ((): LibraryCollectionOrganizerSurfaceState => {
    if (!visible) return { phase: "closed" };
    switch (step) {
      case "loading":
        return { phase: "loading", title: dialogTitle };
      case "applying":
        return { phase: "applying", title: dialogTitle };
      case "initial-preview":
        return initialPreview
          ? {
              phase: "initial-preview",
              title: dialogTitle,
              preview: initialPreview,
            }
          : promptState;
      case "pending-preview":
        return pendingPreview
          ? {
              phase: "pending-preview",
              title: dialogTitle,
              preview: pendingPreview,
            }
          : promptState;
      case "pending-error":
        return error
          ? { phase: "pending-error", title: dialogTitle, error }
          : promptState;
      case "prompt":
        return promptState;
    }
  })();

  const trigger: LibraryCollectionOrganizerTrigger = {
    label: triggerLabel,
    disabled: !pendingModeAvailable && initialPreviewTooLarge,
    ...(!pendingModeAvailable && initialPreviewTooLarge
      ? {
          disabledHint: t("sources:organizer.trigger.limit", {
            formattedCount: formatter.formatNumber(MAX_AI_PREVIEW_BOOKS),
          }),
        }
      : {}),
  };

  return (
    <LibraryCollectionOrganizerSurface
      sourceType={source.source_type}
      trigger={trigger}
      state={surfaceState}
      actions={{
        applyInitialPreview: () => void applyInitialPreview(),
        applyPendingPreview: () => void applyPendingPreview(),
        changeInstruction: setInstruction,
        close: closeDialog,
        editInstruction,
        open: openOrganizer,
        openSettings,
        previewInitial: () => void runInitialPreview(),
        retryPendingPreview: () => void runPendingPreview(),
      }}
    />
  );
}
