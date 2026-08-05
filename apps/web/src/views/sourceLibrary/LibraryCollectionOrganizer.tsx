import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { LocalSourceLibrarySource } from "@lumoralingo/api";
import {
  Check,
  ChevronDown,
  Info,
  Loader2,
  Settings,
  WandSparkles,
} from "lucide-react";

import {
  libraryCollectionAI,
  type LibraryCollectionAIApplyResponse,
  type LibraryCollectionAIBook,
  type LibraryCollectionAIPendingPreviewResponse,
  type LibraryCollectionAIPreviewQuality,
  type LibraryCollectionAIPreviewResponse,
} from "../../api/libraryCollectionAI";
import { ApiError } from "../../api/auth";
import { Dialog, DialogButton } from "../../components/ui";
import {
  MAX_AI_PREVIEW_BOOKS,
  hasConfirmedIntentScheme,
  itemCountForSource,
  pendingItemCount,
} from "./libraryCollectionOrganizerState";

const INSTRUCTION_MAX_LENGTH = 1000;

const INSTRUCTION_EXAMPLES = [
  "Group by topic, and keep books from the same series together.",
  "Group by English level: beginner, intermediate, and advanced.",
  "Separate fiction, nonfiction, language learning, and reference books.",
];

type OrganizerMode = "initial" | "pending";
type OrganizerStep =
  | "prompt"
  | "loading"
  | "initial-preview"
  | "pending-preview"
  | "applying"
  | "pending-error";

type OrganizerError = {
  message: string;
  openSettings: boolean;
};

type LibraryCollectionOrganizerProps = {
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

const organizerError = (error: unknown): OrganizerError => {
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

const bookMeta = (book: LibraryCollectionAIBook) =>
  [book.author, book.language, book.source_format?.toUpperCase()]
    .filter((value): value is string => Boolean(value?.trim()))
    .join(" · ");

function PreviewBookList({
  books,
  fallbackItemIds,
}: {
  books: LibraryCollectionAIBook[];
  fallbackItemIds: Set<string>;
}) {
  if (books.length === 0) {
    return (
      <p className="border-t border-border-default px-4 py-3 text-sm text-text-muted">
        No current books. This collection can still be used for future books.
      </p>
    );
  }

  return (
    <ul className="divide-y divide-border-default border-t border-border-default">
      {books.map((book) => {
        const metadata = bookMeta(book);
        const needsReview = fallbackItemIds.has(book.item_id);
        return (
          <li key={book.item_id} className="px-4 py-3">
            <p className="text-sm font-semibold text-text-primary">
              {book.title}
            </p>
            {metadata || needsReview ? (
              <p className="mt-1 text-xs text-text-muted">
                {[
                  metadata,
                  needsReview ? "Kept unclassified after AI checks" : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

function PreviewCollectionRow({
  eyebrow,
  fallbackItemIds,
  itemCount,
  items,
  summary,
  title,
}: {
  eyebrow?: string;
  fallbackItemIds: Set<string>;
  itemCount: number;
  items: LibraryCollectionAIBook[];
  summary?: string | null;
  title: string;
}) {
  return (
    <details className="group border-b border-border-default last:border-b-0">
      <summary className="flex cursor-pointer list-none items-start justify-between gap-4 px-4 py-4 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-action-primary-bg">
        <span className="min-w-0">
          {eyebrow ? (
            <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-text-muted">
              {eyebrow}
            </span>
          ) : null}
          <span className="block font-semibold text-text-primary">{title}</span>
          {summary ? (
            <span className="mt-1 block text-sm leading-relaxed text-text-muted">
              {summary}
            </span>
          ) : null}
        </span>
        <span className="flex shrink-0 items-center gap-2 text-xs font-semibold text-text-muted">
          {pluralize(itemCount, "book")}
          <ChevronDown
            className="h-4 w-4 transition-transform group-open:rotate-180"
            aria-hidden="true"
          />
        </span>
      </summary>
      <PreviewBookList books={items} fallbackItemIds={fallbackItemIds} />
    </details>
  );
}

const fallbackQuality = (): LibraryCollectionAIPreviewQuality => ({
  status: "degraded",
  checked_item_count: 0,
  fallback_item_count: 0,
  fallback_item_ids: [],
  warnings: ["No independent quality result was returned."],
});

function PreviewQuality({
  quality,
}: {
  quality: LibraryCollectionAIPreviewQuality;
}) {
  const verified = quality.status === "verified";
  const warnings = quality.warnings ?? [];

  return (
    <div className="flex items-start gap-3 border-y border-border-default py-3 text-sm text-text-secondary">
      {verified ? (
        <Check
          className="mt-0.5 h-4 w-4 shrink-0 text-text-muted"
          aria-hidden="true"
        />
      ) : (
        <Info
          className="mt-0.5 h-4 w-4 shrink-0 text-text-muted"
          aria-hidden="true"
        />
      )}
      <div>
        <p className="font-semibold text-text-primary">
          {verified
            ? "Second-pass check completed"
            : "Review these suggestions carefully"}
        </p>
        {verified ? (
          <p className="mt-1 text-text-muted">
            {pluralize(quality.checked_item_count, "book")} checked before this
            preview was returned.
          </p>
        ) : warnings.length > 0 ? (
          <ul className="mt-1 space-y-1 text-text-muted">
            {warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-text-muted">
            Some assignments could not be independently verified.
          </p>
        )}
      </div>
    </div>
  );
}

function InitialPreview({
  preview,
}: {
  preview: LibraryCollectionAIPreviewResponse;
}) {
  const collections = preview.collections ?? [];
  const unclassifiedItems = preview.unclassified_items ?? [];
  const quality = preview.quality ?? fallbackQuality();
  const assignedItemIds = new Set(
    collections.flatMap((collection) => collection.item_ids ?? []),
  );
  const fallbackItemIds = new Set(quality.fallback_item_ids ?? []);

  return (
    <div className="space-y-5">
      <div>
        <p className="text-sm text-text-muted">
          {pluralize(collections.length, "collection")} ·{" "}
          {pluralize(assignedItemIds.size, "categorized book")} ·{" "}
          {pluralize(unclassifiedItems.length, "unclassified book")}
        </p>
        <p className="mt-1 text-sm text-text-secondary">
          Review the proposed structure before replacing the current automatic
          or AI collections.
        </p>
      </div>

      <PreviewQuality quality={quality} />

      <div className="overflow-hidden rounded-xl border border-border-default bg-surface-card">
        {collections.map((collection) => (
          <PreviewCollectionRow
            key={collection.candidate_key}
            fallbackItemIds={fallbackItemIds}
            itemCount={collection.item_count}
            items={collection.items ?? []}
            summary={collection.summary}
            title={collection.title}
          />
        ))}
        <PreviewCollectionRow
          eyebrow="Fallback"
          fallbackItemIds={fallbackItemIds}
          itemCount={unclassifiedItems.length}
          items={unclassifiedItems}
          summary="Books that do not safely match a confirmed collection."
          title="Unclassified"
        />
      </div>
    </div>
  );
}

function PendingPreview({
  preview,
}: {
  preview: LibraryCollectionAIPendingPreviewResponse;
}) {
  const existing = (preview.existing_collections ?? []).filter(
    (collection) => collection.item_count > 0,
  );
  const proposed = preview.proposed_collections ?? [];
  const unclassifiedItems = preview.unclassified_items ?? [];
  const quality = preview.quality ?? fallbackQuality();
  const fallbackItemIds = new Set(quality.fallback_item_ids ?? []);

  return (
    <div className="space-y-5">
      <div>
        <p className="text-sm text-text-muted">
          {pluralize(preview.pending_item_count, "new book")} ·{" "}
          {pluralize(existing.length, "existing collection")} ·{" "}
          {pluralize(proposed.length, "new collection")} ·{" "}
          {pluralize(unclassifiedItems.length, "unclassified book")}
        </p>
        <p className="mt-1 text-sm text-text-secondary">
          Existing book memberships will not change.
        </p>
      </div>

      <PreviewQuality quality={quality} />

      <div className="overflow-hidden rounded-xl border border-border-default bg-surface-card">
        {existing.map((collection) => (
          <PreviewCollectionRow
            key={collection.collection_key}
            eyebrow="Join existing collection"
            fallbackItemIds={fallbackItemIds}
            itemCount={collection.item_count}
            items={collection.items ?? []}
            summary={collection.summary}
            title={collection.title}
          />
        ))}
        {proposed.map((collection) => (
          <PreviewCollectionRow
            key={collection.candidate_key}
            eyebrow="Create new collection"
            fallbackItemIds={fallbackItemIds}
            itemCount={collection.item_count}
            items={collection.items ?? []}
            summary={collection.summary}
            title={collection.title}
          />
        ))}
        {unclassifiedItems.length > 0 ? (
          <PreviewCollectionRow
            eyebrow="Keep unclassified"
            fallbackItemIds={fallbackItemIds}
            itemCount={unclassifiedItems.length}
            items={unclassifiedItems}
            summary="These books will remain available from All books and Unclassified."
            title="Unclassified"
          />
        ) : null}
      </div>
    </div>
  );
}

function ErrorMessage({
  error,
  onOpenSettings,
}: {
  error: OrganizerError;
  onOpenSettings: () => void;
}) {
  return (
    <div className="mb-5 border-y border-border-default py-3" role="alert">
      <p className="text-sm font-semibold text-text-primary">
        AI organization was not completed
      </p>
      <p className="mt-1 text-sm text-text-muted">{error.message}</p>
      {error.openSettings ? (
        <button
          type="button"
          onClick={onOpenSettings}
          className="mt-3 inline-flex items-center gap-2 text-sm font-semibold text-action-primary-bg hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg"
        >
          <Settings className="h-4 w-4" aria-hidden="true" />
          Open Settings
        </button>
      ) : null}
    </div>
  );
}

const appliedMessage = (
  response: LibraryCollectionAIApplyResponse,
  prefix: string,
) => {
  const unclassifiedCount = response.unclassified_item_count;
  return `${prefix} ${pluralize(unclassifiedCount, "book")} remain in Unclassified.`;
};

const pendingIdsFromPreview = (
  preview: LibraryCollectionAIPendingPreviewResponse,
) =>
  Array.from(
    new Set([
      ...(preview.existing_collections ?? []).flatMap(
        (collection) => collection.item_ids ?? [],
      ),
      ...(preview.proposed_collections ?? []).flatMap(
        (collection) => collection.item_ids ?? [],
      ),
      ...(preview.unclassified_items ?? []).map((book) => book.item_id),
    ]),
  ).sort();

export function LibraryCollectionOrganizer({
  onApplied,
  source,
}: LibraryCollectionOrganizerProps) {
  const navigate = useNavigate();
  const requestControllerRef = useRef<AbortController | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [mode, setMode] = useState<OrganizerMode>("initial");
  const [step, setStep] = useState<OrganizerStep>("prompt");
  const [instruction, setInstruction] = useState("");
  const [error, setError] = useState<OrganizerError | null>(null);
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
    setIsOpen(false);
    setStep("prompt");
    setError(null);
    setInitialPreview(null);
    setPendingPreview(null);
  };

  const finishSuccessfully = async (message: string) => {
    requestControllerRef.current = null;
    setIsOpen(false);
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
      const preview = await libraryCollectionAI.preview(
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
      const preview = await libraryCollectionAI.previewPending(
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
    setIsOpen(true);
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
    if (!initialPreview || (initialPreview.collections ?? []).length === 0)
      return;
    const controller = beginRequest();
    setError(null);
    setStep("applying");
    try {
      const response = await libraryCollectionAI.apply(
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
    const pendingItemIds = pendingIdsFromPreview(pendingPreview);
    if (pendingItemIds.length === 0) return;
    const controller = beginRequest();
    setError(null);
    setStep("applying");
    try {
      const response = await libraryCollectionAI.applyPending(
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

  const footer = (() => {
    if (step === "loading") {
      return (
        <DialogButton variant="ghost" onClick={closeDialog}>
          Cancel
        </DialogButton>
      );
    }
    if (step === "applying") {
      return (
        <DialogButton disabled>
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          Applying…
        </DialogButton>
      );
    }
    if (step === "initial-preview") {
      return (
        <>
          <DialogButton
            variant="ghost"
            onClick={() => {
              setError(null);
              setInitialPreview(null);
              setStep("prompt");
            }}
          >
            Change instruction
          </DialogButton>
          <DialogButton
            disabled={
              !initialPreview || (initialPreview.collections ?? []).length === 0
            }
            onClick={() => void applyInitialPreview()}
          >
            Apply collections
          </DialogButton>
        </>
      );
    }
    if (step === "pending-preview") {
      return (
        <>
          <DialogButton variant="ghost" onClick={closeDialog}>
            Cancel
          </DialogButton>
          <DialogButton
            disabled={
              !pendingPreview ||
              pendingIdsFromPreview(pendingPreview).length === 0
            }
            onClick={() => void applyPendingPreview()}
          >
            Apply decisions
          </DialogButton>
        </>
      );
    }
    if (step === "pending-error") {
      return (
        <>
          <DialogButton variant="ghost" onClick={closeDialog}>
            Cancel
          </DialogButton>
          <DialogButton onClick={() => void runPendingPreview()}>
            Try again
          </DialogButton>
        </>
      );
    }
    return (
      <>
        <DialogButton variant="ghost" onClick={closeDialog}>
          Cancel
        </DialogButton>
        <DialogButton
          disabled={!normalizedInstruction || initialPreviewTooLarge}
          onClick={() => void runInitialPreview()}
        >
          Preview organization
        </DialogButton>
      </>
    );
  })();

  return (
    <>
      <button
        type="button"
        aria-label={triggerLabel}
        onClick={openOrganizer}
        disabled={!pendingModeAvailable && initialPreviewTooLarge}
        title={
          !pendingModeAvailable && initialPreviewTooLarge
            ? `AI organization supports up to ${MAX_AI_PREVIEW_BOOKS} books per preview.`
            : triggerLabel
        }
        className="inline-flex items-center justify-center p-1.5 text-text-secondary transition-colors hover:text-action-primary-bg focus:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg/25 disabled:cursor-not-allowed disabled:opacity-55"
      >
        <span className="relative inline-flex h-4 w-4" aria-hidden="true">
          <WandSparkles className="absolute inset-0 h-4 w-4" />
          <WandSparkles className="animate-ai-icon-sheen absolute inset-0 h-4 w-4 brightness-200" />
        </span>
      </button>

      <Dialog
        isOpen={isOpen}
        onClose={closeDialog}
        title={dialogTitle}
        maxWidth="max-w-4xl"
        footer={footer}
      >
        {step === "loading" ? (
          <div
            className="flex min-h-48 flex-col items-center justify-center text-center"
            role="status"
          >
            <Loader2
              className="mb-4 h-6 w-6 animate-spin text-text-muted"
              aria-hidden="true"
            />
            <p className="font-semibold text-text-primary">
              Creating and checking suggestions…
            </p>
            <p className="mt-2 max-w-md text-sm text-text-muted">
              Nothing changes until you review and apply the result.
            </p>
          </div>
        ) : step === "applying" ? (
          <div
            className="flex min-h-40 flex-col items-center justify-center text-center"
            role="status"
          >
            <Loader2
              className="mb-4 h-6 w-6 animate-spin text-text-muted"
              aria-hidden="true"
            />
            <p className="font-semibold text-text-primary">
              Applying the reviewed collections…
            </p>
          </div>
        ) : step === "initial-preview" && initialPreview ? (
          <InitialPreview preview={initialPreview} />
        ) : step === "pending-preview" && pendingPreview ? (
          <PendingPreview preview={pendingPreview} />
        ) : step === "pending-error" && error ? (
          <ErrorMessage
            error={error}
            onOpenSettings={() => {
              closeDialog();
              navigate("/settings");
            }}
          />
        ) : (
          <div>
            {error ? (
              <ErrorMessage
                error={error}
                onOpenSettings={() => {
                  closeDialog();
                  navigate("/settings");
                }}
              />
            ) : null}

            <label
              htmlFor="library-collection-instruction"
              className="text-sm font-semibold text-text-primary"
            >
              How should this shelf be organized?
            </label>
            <textarea
              id="library-collection-instruction"
              value={instruction}
              maxLength={INSTRUCTION_MAX_LENGTH}
              onChange={(event) => setInstruction(event.target.value)}
              placeholder="For example: group by topic, keep series together, and separate reference books."
              className="mt-2 min-h-32 w-full resize-y rounded-xl border border-border-default bg-surface-canvas px-4 py-3 text-sm leading-relaxed text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-action-primary-bg/45 focus:ring-2 focus:ring-action-primary-bg/10"
            />
            <div className="mt-2 flex items-center justify-between gap-4 text-xs text-text-muted">
              <span>One sentence is enough.</span>
              <span>
                {instruction.length}/{INSTRUCTION_MAX_LENGTH}
              </span>
            </div>

            <div className="mt-5">
              <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-text-muted">
                Examples
              </p>
              <div className="flex flex-wrap gap-2">
                {INSTRUCTION_EXAMPLES.map((example) => (
                  <button
                    key={example}
                    type="button"
                    onClick={() => setInstruction(example)}
                    className="rounded-full border border-border-default bg-surface-card px-3 py-1.5 text-left text-xs text-text-secondary transition-colors hover:bg-surface-raised hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg/25"
                  >
                    {example}
                  </button>
                ))}
              </div>
            </div>

            <div className="mt-6 flex items-start gap-2 border-t border-border-default pt-4 text-xs leading-relaxed text-text-muted">
              <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <p>
                AI receives book metadata such as title, author, summary,
                language, format, and folder label. Book contents and absolute
                paths are not sent.
              </p>
            </div>
          </div>
        )}
      </Dialog>
    </>
  );
}
