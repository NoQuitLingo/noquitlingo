import { useEffect, useRef, useState } from "react";
import { useRouter } from "expo-router";
import {
  ApiError,
  type LibraryCollectionAIApplyResponse,
  type LibraryCollectionAIPendingPreviewResponse,
  type LibraryCollectionAIPreviewResponse,
  type LocalSourceLibrarySource,
  sourcesApi,
} from "@lumoralingo/api";
import {
  MAX_AI_PREVIEW_BOOKS,
  hasConfirmedIntentScheme,
  itemCountForSource,
  pendingItemCount,
  pendingItemIdsFromPreview,
} from "@lumoralingo/shared";

import { mobileRoutes } from "../../../navigation/routes";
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

const pluralize = (count: number, singular: string, plural = `${singular}s`) =>
  `${count} ${count === 1 ? singular : plural}`;

const isAbortError = (error: unknown) =>
  error instanceof Error && error.name === "AbortError";

const detailMessage = (details: unknown): string | null => {
  if (typeof details === "string" && details.trim()) return details.trim();
  if (!details || typeof details !== "object") return null;
  const record = details as Record<string, unknown>;
  if (typeof record.detail === "string" && record.detail.trim()) {
    return record.detail.trim();
  }
  if (typeof record.message === "string" && record.message.trim()) {
    return record.message.trim();
  }
  return null;
};

const organizerError = (error: unknown): LibraryCollectionOrganizerError => {
  if (error instanceof ApiError) {
    if (error.status === 409) {
      return {
        message:
          "The bookshelf or collection scheme changed. Create a fresh preview before applying.",
        openSettings: false,
      };
    }
    if (error.status === 503) {
      return {
        message:
          "The configured AI is unavailable. Check the AI provider in Settings, then try again.",
        openSettings: true,
      };
    }
    if (error.status === 413) {
      return {
        message:
          detailMessage(error.details) ??
          "This shelf is too large for one AI organization preview.",
        openSettings: false,
      };
    }
    return {
      message:
        detailMessage(error.details) ||
        error.message ||
        "The AI organization request failed.",
      openSettings: false,
    };
  }
  return {
    message:
      error instanceof Error && error.message.trim()
        ? error.message
        : "The AI organization request failed.",
    openSettings: false,
  };
};

const appliedMessage = (
  response: LibraryCollectionAIApplyResponse,
  prefix: string,
) => {
  const count = response.unclassified_item_count;
  return `${prefix} ${pluralize(count, "book")} ${count === 1 ? "remains" : "remain"} in Unclassified.`;
};

export function LibraryCollectionOrganizer({
  client = sourcesApi,
  onApplied,
  source,
}: LibraryCollectionOrganizerProps) {
  const router = useRouter();
  const requestControllerRef = useRef<AbortController | null>(null);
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
    ? `Review ${pendingCount} new`
    : hasIntentScheme
      ? "Reorganize with AI"
      : "Organize with AI";
  const dialogTitle =
    mode === "pending"
      ? "Review new books"
      : hasIntentScheme
        ? "Reorganize books with AI"
        : "Organize books with AI";

  const beginRequest = () => {
    requestControllerRef.current?.abort();
    const controller = new AbortController();
    requestControllerRef.current = controller;
    return controller;
  };

  const closeDialog = () => {
    if (step === "applying") return;
    requestControllerRef.current?.abort();
    requestControllerRef.current = null;
    setVisible(false);
    setStep("prompt");
    setError(null);
    setInitialPreview(null);
    setPendingPreview(null);
  };

  const finishSuccessfully = async (message: string) => {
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
      const preview = await client.previewLibraryCollectionAI(
        {
          source_id: source.source_id,
          instruction: normalizedInstruction,
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setInitialPreview(preview);
      setStep("initial-preview");
    } catch (requestError) {
      if (controller.signal.aborted || isAbortError(requestError)) return;
      setError(organizerError(requestError));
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
      const preview = await client.previewPendingLibraryCollectionAI(
        { source_id: source.source_id },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setPendingPreview(preview);
      setStep("pending-preview");
    } catch (requestError) {
      if (controller.signal.aborted || isAbortError(requestError)) return;
      setError(organizerError(requestError));
      setStep("pending-error");
    } finally {
      if (requestControllerRef.current === controller) {
        requestControllerRef.current = null;
      }
    }
  };

  const openOrganizer = () => {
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
    if (!initialPreview || (initialPreview.collections ?? []).length === 0) {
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
      );
      if (controller.signal.aborted) return;
      await finishSuccessfully(
        appliedMessage(
          response,
          `${pluralize(response.collections?.length ?? 0, "collection")} applied.`,
        ),
      );
    } catch (requestError) {
      if (controller.signal.aborted || isAbortError(requestError)) return;
      setError(organizerError(requestError));
      setInitialPreview(null);
      setStep("prompt");
    } finally {
      if (requestControllerRef.current === controller) {
        requestControllerRef.current = null;
      }
    }
  };

  const applyPendingPreview = async () => {
    if (!pendingPreview) return;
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
      );
      if (controller.signal.aborted) return;
      await finishSuccessfully(
        appliedMessage(
          response,
          `${pluralize(pendingPreview.pending_item_count, "new book")} reviewed.`,
        ),
      );
    } catch (requestError) {
      if (controller.signal.aborted || isAbortError(requestError)) return;
      setError(organizerError(requestError));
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
          disabledHint: `AI organization supports up to ${MAX_AI_PREVIEW_BOOKS} books per preview.`,
        }
      : {}),
  };

  return (
    <LibraryCollectionOrganizerSurface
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
