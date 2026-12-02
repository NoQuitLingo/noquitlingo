import { useI18n } from "@lumoralingo/i18n/react";
import type {
  LibraryCollectionAIBook,
  LibraryCollectionAIPendingPreviewResponse,
  LibraryCollectionAIPreviewQuality,
  LibraryCollectionAIPreviewResponse,
} from "../../api/libraryCollectionAI";
import {
  libraryCollectionOrganizerExamples,
  pendingItemIdsFromPreview,
} from "@lumoralingo/shared";
import {
  Check,
  ChevronDown,
  Info,
  Loader2,
  Settings,
  // eslint-disable-next-line no-restricted-imports -- Approved original collection-organizer action icon, not decorative use.
  WandSparkles,
} from "lucide-react";

import { Dialog, DialogButton } from "../../components/ui";

const INSTRUCTION_MAX_LENGTH = 1000;

export type LibraryCollectionOrganizerError = {
  message: string;
  openSettings: boolean;
};

export type LibraryCollectionOrganizerTrigger = {
  disabled: boolean;
  disabledHint?: string;
  label: string;
};

export type LibraryCollectionOrganizerSurfaceState =
  | { phase: "closed" }
  | {
      phase: "prompt";
      title: string;
      instruction: string;
      error: LibraryCollectionOrganizerError | null;
      previewDisabled: boolean;
    }
  | { phase: "loading"; title: string }
  | {
      phase: "initial-preview";
      title: string;
      preview: LibraryCollectionAIPreviewResponse;
      replacesCollections?: boolean;
    }
  | {
      phase: "pending-preview";
      title: string;
      preview: LibraryCollectionAIPendingPreviewResponse;
    }
  | { phase: "applying"; title: string }
  | {
      phase: "pending-error";
      title: string;
      error: LibraryCollectionOrganizerError;
    };

export type LibraryCollectionOrganizerSurfaceActions = {
  applyInitialPreview: () => void;
  applyPendingPreview: () => void;
  changeInstruction: (instruction: string) => void;
  close: () => void;
  editInstruction: () => void;
  open: () => void;
  openSettings: () => void;
  previewInitial: () => void;
  retryPendingPreview: () => void;
};

export type LibraryCollectionOrganizerSurfaceProps = {
  actions: LibraryCollectionOrganizerSurfaceActions;
  state: LibraryCollectionOrganizerSurfaceState;
  trigger: LibraryCollectionOrganizerTrigger;
  sourceType?: string;
};

const bookMeta = (book: LibraryCollectionAIBook) =>
  [
    book.author,
    book.series,
    book.narrator,
    book.language,
    book.source_format?.toUpperCase(),
  ]
    .filter((value): value is string => Boolean(value?.trim()))
    .join(" · ");

function PreviewBookList({
  books,
  fallbackItemIds,
}: {
  books: LibraryCollectionAIBook[];
  fallbackItemIds: Set<string>;
}) {
  const { t } = useI18n();
  if (books.length === 0) {
    return (
      <p className="border-t border-border-default px-4 py-3 text-sm text-text-muted">
        {t("sources:organizer.bookList.empty")}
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
                  needsReview
                    ? t("sources:organizer.bookList.keptUnclassified")
                    : "",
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
  description,
  eyebrow,
  fallbackItemIds,
  itemCount,
  items,
  summary,
  title,
}: {
  description?: string | null;
  eyebrow?: string;
  fallbackItemIds: Set<string>;
  itemCount: number;
  items: LibraryCollectionAIBook[];
  summary?: string;
  title: string;
}) {
  const { formatter, t } = useI18n();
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
          {t("sources:organizer.counts.book", {
            count: itemCount,
            formattedCount: formatter.formatNumber(itemCount),
          })}
          <ChevronDown
            className="h-4 w-4 transition-transform group-open:rotate-180"
            aria-hidden="true"
          />
        </span>
      </summary>
      {description ? (
        <p className="px-4 pb-2 text-sm leading-relaxed text-text-muted">
          {description}
        </p>
      ) : null}
      <PreviewBookList books={items} fallbackItemIds={fallbackItemIds} />
    </details>
  );
}

const fallbackQuality = (): LibraryCollectionAIPreviewQuality => ({
  status: "degraded",
  checked_item_count: 0,
  fallback_item_count: 0,
  fallback_item_ids: [],
  warnings: [],
});

function PreviewQuality({
  quality,
}: {
  quality: LibraryCollectionAIPreviewQuality;
}) {
  const { formatter, t } = useI18n();
  const verified = quality.status === "verified";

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
            ? t("sources:organizer.quality.verifiedTitle")
            : t("sources:organizer.quality.reviewTitle")}
        </p>
        {verified ? (
          <p className="mt-1 text-text-muted">
            {t("sources:organizer.quality.checked", {
              count: quality.checked_item_count,
              formattedCount: formatter.formatNumber(
                quality.checked_item_count,
              ),
            })}
          </p>
        ) : (
          <p className="mt-1 text-text-muted">
            {t("sources:organizer.quality.unverified")}
          </p>
        )}
      </div>
    </div>
  );
}

function InitialPreview({
  preview,
  replacesCollections,
}: {
  preview: LibraryCollectionAIPreviewResponse;
  replacesCollections?: boolean;
}) {
  const { formatter, t } = useI18n();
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
          {t("sources:organizer.counts.collection", {
            count: collections.length,
            formattedCount: formatter.formatNumber(collections.length),
          })}{" "}
          ·{" "}
          {t("sources:organizer.counts.categorizedBook", {
            count: assignedItemIds.size,
            formattedCount: formatter.formatNumber(assignedItemIds.size),
          })}{" "}
          ·{" "}
          {t("sources:organizer.counts.unclassifiedBook", {
            count: unclassifiedItems.length,
            formattedCount: formatter.formatNumber(unclassifiedItems.length),
          })}
        </p>
        {replacesCollections ? (
          <p className="mt-1 text-sm text-text-secondary">
            {t("sources:organizer.initial.description")}
          </p>
        ) : null}
      </div>

      <PreviewQuality quality={quality} />

      <div className="overflow-hidden rounded-xl border border-border-default bg-surface-card">
        {collections.map((collection) => (
          <PreviewCollectionRow
            key={collection.candidate_key}
            description={collection.summary}
            fallbackItemIds={fallbackItemIds}
            itemCount={collection.item_count}
            items={collection.items ?? []}
            title={collection.title}
          />
        ))}
        <PreviewCollectionRow
          eyebrow={t("sources:organizer.rows.fallback")}
          fallbackItemIds={fallbackItemIds}
          itemCount={unclassifiedItems.length}
          items={unclassifiedItems}
          summary={t("sources:organizer.rows.unclassifiedSummary")}
          title={t("sources:organizer.rows.unclassified")}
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
  const { formatter, t } = useI18n();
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
          {t("sources:organizer.counts.newBook", {
            count: preview.pending_item_count,
            formattedCount: formatter.formatNumber(preview.pending_item_count),
          })}{" "}
          ·{" "}
          {t("sources:organizer.counts.existingCollection", {
            count: existing.length,
            formattedCount: formatter.formatNumber(existing.length),
          })}{" "}
          ·{" "}
          {t("sources:organizer.counts.newCollection", {
            count: proposed.length,
            formattedCount: formatter.formatNumber(proposed.length),
          })}{" "}
          ·{" "}
          {t("sources:organizer.counts.unclassifiedBook", {
            count: unclassifiedItems.length,
            formattedCount: formatter.formatNumber(unclassifiedItems.length),
          })}
        </p>
        <p className="mt-1 text-sm text-text-secondary">
          {t("sources:organizer.pending.description")}
        </p>
      </div>

      <PreviewQuality quality={quality} />

      <div className="overflow-hidden rounded-xl border border-border-default bg-surface-card">
        {existing.map((collection) => (
          <PreviewCollectionRow
            key={collection.collection_key}
            description={collection.summary}
            eyebrow={t("sources:organizer.rows.joinExisting")}
            fallbackItemIds={fallbackItemIds}
            itemCount={collection.item_count}
            items={collection.items ?? []}
            title={collection.title}
          />
        ))}
        {proposed.map((collection) => (
          <PreviewCollectionRow
            key={collection.candidate_key}
            description={collection.summary}
            eyebrow={t("sources:organizer.rows.createNew")}
            fallbackItemIds={fallbackItemIds}
            itemCount={collection.item_count}
            items={collection.items ?? []}
            title={collection.title}
          />
        ))}
        {unclassifiedItems.length > 0 ? (
          <PreviewCollectionRow
            eyebrow={t("sources:organizer.rows.keepUnclassified")}
            fallbackItemIds={fallbackItemIds}
            itemCount={unclassifiedItems.length}
            items={unclassifiedItems}
            summary={t("sources:organizer.rows.keepUnclassifiedSummary")}
            title={t("sources:organizer.rows.unclassified")}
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
  error: LibraryCollectionOrganizerError;
  onOpenSettings: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="mb-5 border-y border-border-default py-3" role="alert">
      <p className="text-sm font-semibold text-text-primary">
        {t("sources:organizer.errorTitle")}
      </p>
      <p className="mt-1 text-sm text-text-muted">{error.message}</p>
      {error.openSettings ? (
        <button
          type="button"
          onClick={onOpenSettings}
          className="mt-3 inline-flex items-center gap-2 text-sm font-semibold text-action-primary-bg hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg"
        >
          <Settings className="h-4 w-4" aria-hidden="true" />
          {t("sources:organizer.actions.openSettings")}
        </button>
      ) : null}
    </div>
  );
}

export function LibraryCollectionOrganizerSurface({
  actions,
  state,
  trigger,
  sourceType = "reading",
}: LibraryCollectionOrganizerSurfaceProps) {
  const { formatter, t } = useI18n();
  const instructionExamples = libraryCollectionOrganizerExamples(
    sourceType,
    t,
  ).map((example) => example.instruction);
  const footer = (() => {
    switch (state.phase) {
      case "loading":
        return (
          <DialogButton variant="ghost" onClick={actions.close}>
            {t("sources:organizer.actions.cancel")}
          </DialogButton>
        );
      case "applying":
        return (
          <DialogButton disabled>
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            {t("sources:organizer.actions.applying")}
          </DialogButton>
        );
      case "initial-preview":
        return (
          <>
            <DialogButton variant="ghost" onClick={actions.editInstruction}>
              {t("sources:organizer.actions.changeInstruction")}
            </DialogButton>
            <DialogButton
              disabled={(state.preview.collections ?? []).length === 0}
              onClick={actions.applyInitialPreview}
            >
              {t("sources:organizer.actions.applyCollections")}
            </DialogButton>
          </>
        );
      case "pending-preview":
        return (
          <>
            <DialogButton variant="ghost" onClick={actions.close}>
              {t("sources:organizer.actions.cancel")}
            </DialogButton>
            <DialogButton
              disabled={pendingItemIdsFromPreview(state.preview).length === 0}
              onClick={actions.applyPendingPreview}
            >
              {t("sources:organizer.actions.applyDecisions")}
            </DialogButton>
          </>
        );
      case "pending-error":
        return (
          <>
            <DialogButton variant="ghost" onClick={actions.close}>
              {t("sources:organizer.actions.cancel")}
            </DialogButton>
            <DialogButton onClick={actions.retryPendingPreview}>
              {t("sources:organizer.actions.tryAgain")}
            </DialogButton>
          </>
        );
      case "prompt":
        return (
          <>
            <DialogButton variant="ghost" onClick={actions.close}>
              {t("sources:organizer.actions.cancel")}
            </DialogButton>
            <DialogButton
              disabled={state.previewDisabled}
              onClick={actions.previewInitial}
            >
              {t("sources:organizer.actions.preview")}
            </DialogButton>
          </>
        );
      case "closed":
        return null;
    }
  })();

  const isOpen = state.phase !== "closed";
  const dialogTitle = isOpen ? state.title : trigger.label;

  return (
    <>
      <button
        type="button"
        aria-label={trigger.label}
        onClick={actions.open}
        disabled={trigger.disabled}
        title={trigger.disabledHint ?? trigger.label}
        className="inline-flex items-center justify-center p-1.5 text-text-secondary transition-colors hover:text-action-primary-bg focus:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg/25 disabled:cursor-not-allowed disabled:opacity-55"
      >
        <span className="relative inline-flex h-4 w-4" aria-hidden="true">
          <WandSparkles className="absolute inset-0 h-4 w-4" />
          <WandSparkles className="animate-ai-icon-sheen absolute inset-0 h-4 w-4 brightness-200" />
        </span>
      </button>

      <Dialog
        isOpen={isOpen}
        onClose={actions.close}
        title={dialogTitle}
        maxWidth="max-w-4xl"
        footer={footer}
      >
        {state.phase === "loading" ? (
          <div
            className="flex min-h-48 flex-col items-center justify-center text-center"
            role="status"
          >
            <Loader2
              className="mb-4 h-6 w-6 animate-spin text-text-muted"
              aria-hidden="true"
            />
            <p className="font-semibold text-text-primary">
              {t("sources:organizer.loading.creating")}
            </p>
            <p className="mt-2 max-w-md text-sm text-text-muted">
              {t("sources:organizer.loading.creatingMessage")}
            </p>
          </div>
        ) : state.phase === "applying" ? (
          <div
            className="flex min-h-40 flex-col items-center justify-center text-center"
            role="status"
          >
            <Loader2
              className="mb-4 h-6 w-6 animate-spin text-text-muted"
              aria-hidden="true"
            />
            <p className="font-semibold text-text-primary">
              {t("sources:organizer.loading.applying")}
            </p>
          </div>
        ) : state.phase === "initial-preview" ? (
          <InitialPreview
            preview={state.preview}
            replacesCollections={state.replacesCollections}
          />
        ) : state.phase === "pending-preview" ? (
          <PendingPreview preview={state.preview} />
        ) : state.phase === "pending-error" ? (
          <ErrorMessage
            error={state.error}
            onOpenSettings={actions.openSettings}
          />
        ) : state.phase === "prompt" ? (
          <div>
            {state.error ? (
              <ErrorMessage
                error={state.error}
                onOpenSettings={actions.openSettings}
              />
            ) : null}

            <label
              htmlFor="library-collection-instruction"
              className="text-sm font-semibold text-text-primary"
            >
              {t("sources:organizer.prompt.label")}
            </label>
            <textarea
              id="library-collection-instruction"
              value={state.instruction}
              maxLength={INSTRUCTION_MAX_LENGTH}
              onChange={(event) =>
                actions.changeInstruction(event.target.value)
              }
              placeholder={
                sourceType === "reading"
                  ? t("sources:organizer.prompt.placeholder")
                  : instructionExamples[0]
              }
              className="mt-2 min-h-32 w-full resize-y rounded-xl border border-border-default bg-surface-canvas px-4 py-3 text-sm leading-relaxed text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-action-primary-bg/45 focus:ring-2 focus:ring-action-primary-bg/10"
            />
            <div className="mt-2 flex items-center justify-between gap-4 text-xs text-text-muted">
              <span>{t("sources:organizer.prompt.hint")}</span>
              <span>
                {formatter.formatNumber(state.instruction.length)}/
                {formatter.formatNumber(INSTRUCTION_MAX_LENGTH)}
              </span>
            </div>

            <div className="mt-5">
              <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-text-muted">
                {t("sources:organizer.prompt.examples")}
              </p>
              <div className="flex flex-wrap gap-2">
                {instructionExamples.map((example) => (
                  <button
                    key={example}
                    type="button"
                    onClick={() => actions.changeInstruction(example)}
                    className="rounded-full border border-border-default bg-surface-card px-3 py-1.5 text-start text-xs text-text-secondary transition-colors hover:bg-surface-raisedHover hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg/25"
                  >
                    {example}
                  </button>
                ))}
              </div>
            </div>

            <div className="mt-6 flex items-start gap-2 border-t border-border-default pt-4 text-xs leading-relaxed text-text-muted">
              <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <p>{t("sources:organizer.prompt.privacy")}</p>
            </div>
          </div>
        ) : null}
      </Dialog>
    </>
  );
}
