import type {
  LibraryCollectionAIBook,
  LibraryCollectionAIPendingPreviewResponse,
  LibraryCollectionAIPreviewQuality,
  LibraryCollectionAIPreviewResponse,
} from "../../api/libraryCollectionAI";
import { pendingItemIdsFromPreview } from "@lumoralingo/shared";
import {
  Check,
  ChevronDown,
  Info,
  Loader2,
  Settings,
  WandSparkles,
} from "lucide-react";

import { Dialog, DialogButton } from "../../components/ui";

const INSTRUCTION_MAX_LENGTH = 1000;

const INSTRUCTION_EXAMPLES = [
  "Group by topic, and keep books from the same series together.",
  "Group by English level: beginner, intermediate, and advanced.",
  "Separate fiction, nonfiction, language learning, and reference books.",
];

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
};

const pluralize = (count: number, singular: string, plural = `${singular}s`) =>
  `${count} ${count === 1 ? singular : plural}`;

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
  error: LibraryCollectionOrganizerError;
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

export function LibraryCollectionOrganizerSurface({
  actions,
  state,
  trigger,
}: LibraryCollectionOrganizerSurfaceProps) {
  const footer = (() => {
    switch (state.phase) {
      case "loading":
        return (
          <DialogButton variant="ghost" onClick={actions.close}>
            Cancel
          </DialogButton>
        );
      case "applying":
        return (
          <DialogButton disabled>
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            Applying…
          </DialogButton>
        );
      case "initial-preview":
        return (
          <>
            <DialogButton variant="ghost" onClick={actions.editInstruction}>
              Change instruction
            </DialogButton>
            <DialogButton
              disabled={(state.preview.collections ?? []).length === 0}
              onClick={actions.applyInitialPreview}
            >
              Apply collections
            </DialogButton>
          </>
        );
      case "pending-preview":
        return (
          <>
            <DialogButton variant="ghost" onClick={actions.close}>
              Cancel
            </DialogButton>
            <DialogButton
              disabled={pendingItemIdsFromPreview(state.preview).length === 0}
              onClick={actions.applyPendingPreview}
            >
              Apply decisions
            </DialogButton>
          </>
        );
      case "pending-error":
        return (
          <>
            <DialogButton variant="ghost" onClick={actions.close}>
              Cancel
            </DialogButton>
            <DialogButton onClick={actions.retryPendingPreview}>
              Try again
            </DialogButton>
          </>
        );
      case "prompt":
        return (
          <>
            <DialogButton variant="ghost" onClick={actions.close}>
              Cancel
            </DialogButton>
            <DialogButton
              disabled={state.previewDisabled}
              onClick={actions.previewInitial}
            >
              Preview organization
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
              Creating and checking suggestions…
            </p>
            <p className="mt-2 max-w-md text-sm text-text-muted">
              Nothing changes until you review and apply the result.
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
              Applying the reviewed collections…
            </p>
          </div>
        ) : state.phase === "initial-preview" ? (
          <InitialPreview preview={state.preview} />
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
              How should this shelf be organized?
            </label>
            <textarea
              id="library-collection-instruction"
              value={state.instruction}
              maxLength={INSTRUCTION_MAX_LENGTH}
              onChange={(event) =>
                actions.changeInstruction(event.target.value)
              }
              placeholder="For example: group by topic, keep series together, and separate reference books."
              className="mt-2 min-h-32 w-full resize-y rounded-xl border border-border-default bg-surface-canvas px-4 py-3 text-sm leading-relaxed text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-action-primary-bg/45 focus:ring-2 focus:ring-action-primary-bg/10"
            />
            <div className="mt-2 flex items-center justify-between gap-4 text-xs text-text-muted">
              <span>One sentence is enough.</span>
              <span>
                {state.instruction.length}/{INSTRUCTION_MAX_LENGTH}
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
                    onClick={() => actions.changeInstruction(example)}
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
        ) : null}
      </Dialog>
    </>
  );
}
