import type { MessageDescriptor } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import type { ReadingCore } from "@lumoralingo/shared/client-cache";
import type { ContentBlock } from "../content/types";
import ReadingVirtualizedRenderer from "./ReadingVirtualizedRenderer";
import { BackIconButton } from "../ui";
import type { ReadingProgressConflict } from "@lumoralingo/shared";
import { ReadingProgressConflictControls } from "./ReadingProgressConflictControls";

const ignore = () => {};

/** No tracker, lookup or review callbacks are attached to an early core. */
export function ReadingCachedPreview({
  core,
  error,
  onRetry,
  onBack,
  conflict,
}: {
  core: ReadingCore;
  error?: MessageDescriptor | null;
  onRetry: () => void | Promise<unknown>;
  onBack: () => void;
  conflict?: ReadingProgressConflict | null;
}) {
  const { t } = useI18n();
  return (
    <main
      data-testid="reading-cached-preview"
      className="h-safe-viewport flex flex-col bg-surface-canvas text-text-primary"
    >
      <header className="flex items-center gap-3 border-b border-border bg-surface-card px-5 py-3">
        <BackIconButton
          label={t("reading:actions.backToLibrary")}
          onClick={onBack}
        />
        <p
          role={error ? "alert" : "status"}
          className="flex-1 text-sm text-text-secondary"
        >
          {conflict
            ? t("reading:progressConflict.title")
            : t(
                error
                  ? "reading:loadState.previewFailed"
                  : "reading:loadState.previewWaiting",
              )}
        </p>
        {error && !conflict && (
          <button
            type="button"
            onClick={onRetry}
            className="rounded-lg bg-action-primary-bg px-4 py-2 text-sm font-semibold text-action-primary-fg"
          >
            {t("reading:actions.tryAgain")}
          </button>
        )}
      </header>
      {conflict && (
        <ReadingProgressConflictControls
          conflict={conflict}
          onResolved={onRetry}
        />
      )}
      <div className="min-h-0 flex-1">
        <ReadingVirtualizedRenderer
          articleId={core.id}
          documentRevision={
            core.source_type === "epub" ? core.core_revision : undefined
          }
          title={core.title}
          blocks={core.blocks as ContentBlock[]}
          filename={
            typeof core.metadata.filename === "string"
              ? core.metadata.filename
              : undefined
          }
          sentenceCount={core.sentence_count}
          showHighlights={false}
          onWordClick={ignore}
          onImageClick={ignore}
        />
      </div>
    </main>
  );
}
