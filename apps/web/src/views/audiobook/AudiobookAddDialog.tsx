import { useId, useState, type ComponentType } from "react";
import {
  Book,
  CircleAlert,
  Eye,
  FileUp,
  FolderOpen,
  Info,
  Loader2,
  Rss,
} from "lucide-react";
import { useI18n } from "@lumoralingo/i18n/react";

import {
  previewAudiobookFeed,
  subscribeAudiobookFeed,
  type RssAudiobookFeedPreview,
} from "../../api/audiobook";
import { BackIconButton, Dialog, Input } from "../../components/ui";
import { ForwardChevronIcon } from "../../components/ui/DirectionalIcons";
import { resolveBackendResourceUrl } from "../../utils/mediaUrl";
import CachedImage from "../../components/CachedImage";

type AudiobookAddDialogProps = {
  onAddFiles?: () => void;
  onAddFolder?: () => void;
  onClose: () => void;
  onSubscribed: () => void;
};

type AddMethodProps = {
  className?: string;
  description: string;
  disabled?: boolean;
  icon: ComponentType<{ className?: string }>;
  onClick: () => void;
  title: string;
};

function AddMethod({
  className = "",
  description,
  disabled = false,
  icon: Icon,
  onClick,
  title,
}: AddMethodProps) {
  const titleId = useId();
  const descriptionId = useId();

  return (
    <button
      type="button"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      disabled={disabled}
      onClick={onClick}
      className={`group relative grid min-h-24 w-full grid-cols-[2rem_minmax(0,1fr)_auto] items-center gap-3 px-1 py-4 text-start transition-colors hover:bg-surface-cardHover/60 focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-action-primary-bg/50 disabled:cursor-not-allowed disabled:opacity-45 sm:flex sm:min-h-[166px] sm:flex-col sm:items-start sm:px-5 sm:py-6 ${className}`}
    >
      <span className="flex h-8 w-8 shrink-0 items-center justify-center text-action-primary-bg">
        <Icon className="h-5 w-5" aria-hidden="true" />
      </span>
      <span className="min-w-0 sm:mt-4 sm:flex-1">
        <span
          id={titleId}
          className="block text-sm font-bold leading-5 text-text-primary sm:text-base"
        >
          {title}
        </span>
        <span
          id={descriptionId}
          className="mt-1 block text-xs leading-5 text-text-secondary sm:mt-2 sm:text-sm"
        >
          {description}
        </span>
      </span>
      <ForwardChevronIcon
        className="h-4 w-4 shrink-0 text-text-muted transition-transform ltr:group-hover:translate-x-0.5 rtl:group-hover:-translate-x-0.5 sm:absolute sm:end-5 sm:top-7"
        aria-hidden="true"
      />
    </button>
  );
}

export default function AudiobookAddDialog({
  onAddFiles,
  onAddFolder,
  onClose,
  onSubscribed,
}: AudiobookAddDialogProps) {
  const { formatter, t } = useI18n();
  const feedUrlInputId = useId();
  const [step, setStep] = useState<"methods" | "rss">("methods");
  const [feedUrl, setFeedUrl] = useState("");
  const [feedPreview, setFeedPreview] =
    useState<RssAudiobookFeedPreview | null>(null);
  const [operation, setOperation] = useState<"preview" | "subscribe" | null>(
    null,
  );
  const [failure, setFailure] = useState<"preview" | "subscribe" | null>(null);

  const close = () => {
    if (!operation) onClose();
  };

  const openPicker = (picker: (() => void) | undefined) => {
    if (!picker) return;
    picker();
    onClose();
  };

  const preview = async () => {
    const candidate = feedUrl.trim();
    if (!candidate || operation) return;
    setOperation("preview");
    setFailure(null);
    try {
      setFeedPreview(await previewAudiobookFeed(candidate));
    } catch {
      setFeedPreview(null);
      setFailure("preview");
    } finally {
      setOperation(null);
    }
  };

  const subscribe = async () => {
    if (!feedPreview || operation) return;
    setOperation("subscribe");
    setFailure(null);
    try {
      await subscribeAudiobookFeed(feedUrl.trim(), feedPreview);
      onClose();
      onSubscribed();
    } catch (cause: unknown) {
      const changed =
        cause &&
        typeof cause === "object" &&
        "status" in cause &&
        cause.status === 409;
      if (changed) setFeedPreview(null);
      setFailure("subscribe");
    } finally {
      setOperation(null);
    }
  };

  return (
    <Dialog
      isOpen
      onClose={close}
      closeDisabled={Boolean(operation)}
      title={t(
        step === "methods"
          ? "content:audiobook.addAudiobook"
          : "content:audiobook.rss.heading",
      )}
      description={t(
        step === "methods"
          ? "content:audiobook.emptyHint"
          : "content:audiobook.rss.description",
      )}
      headerLeading={
        step === "rss" ? (
          <BackIconButton
            label={t("common:actions.back")}
            disabled={Boolean(operation)}
            onClick={() => {
              setFailure(null);
              setStep("methods");
            }}
            className="bg-surface-subtle"
          />
        ) : undefined
      }
      maxWidth="max-w-3xl"
      presentation="responsive-sheet"
    >
      {step === "methods" ? (
        <div
          data-testid="audiobook-add-methods"
          className={`grid min-h-[288px] sm:min-h-[166px] ${
            onAddFolder ? "sm:grid-cols-3" : "sm:grid-cols-2"
          }`}
        >
          <AddMethod
            icon={Rss}
            title={t("content:audiobook.rss.subscribe")}
            description={t("content:audiobook.rss.description")}
            onClick={() => setStep("rss")}
          />
          <AddMethod
            className="border-t border-border-default sm:border-s sm:border-t-0"
            icon={FileUp}
            title={t("sources:uploads.actions.chooseFiles")}
            description={t("sources:uploads.selection.audiobookFormats")}
            disabled={!onAddFiles}
            onClick={() => openPicker(onAddFiles)}
          />
          {onAddFolder ? (
            <AddMethod
              className="border-t border-border-default sm:border-s sm:border-t-0"
              icon={FolderOpen}
              title={t("content:audiobook.addFolder")}
              description={t("sources:uploads.selection.audiobookGrouping")}
              onClick={() => openPicker(onAddFolder)}
            />
          ) : null}
        </div>
      ) : (
        <div className="min-h-[288px] space-y-4 sm:min-h-[166px] sm:space-y-5">
          <form
            className="space-y-3 border-y border-border-strong py-5"
            onSubmit={(event) => {
              event.preventDefault();
              void preview();
            }}
          >
            <label
              htmlFor={feedUrlInputId}
              className="block text-xs font-bold uppercase tracking-[0.12em] text-text-muted"
            >
              {t("content:audiobook.rss.urlLabel")}
            </label>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
              <Input
                id={feedUrlInputId}
                type="url"
                required
                autoFocus
                icon={Rss}
                disabled={Boolean(operation)}
                value={feedUrl}
                onChange={(event) => {
                  setFeedUrl(event.target.value);
                  setFeedPreview(null);
                  setFailure(null);
                }}
                placeholder={t("content:audiobook.rss.urlPlaceholder")}
                className="min-w-0 flex-1"
              />
              <button
                type="submit"
                disabled={!feedUrl.trim() || Boolean(operation)}
                className="inline-flex min-h-12 shrink-0 items-center justify-center gap-2 rounded-xl bg-action-primary-bg px-5 text-sm font-semibold text-action-primary-fg transition-colors hover:bg-action-primary-bgHover focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-focus-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {operation === "preview" ? (
                  <Loader2
                    className="h-4 w-4 animate-spin"
                    aria-hidden="true"
                  />
                ) : (
                  <Eye className="h-4 w-4" aria-hidden="true" />
                )}
                {t("content:audiobook.rss.preview")}
              </button>
            </div>
          </form>

          {failure ? (
            <div
              role="alert"
              className="flex items-start gap-3 border-s-2 border-status-error-fg bg-status-error-fg/10 px-4 py-3 text-status-error-fg"
            >
              <CircleAlert
                className="mt-0.5 h-4 w-4 shrink-0"
                aria-hidden="true"
              />
              <p className="text-sm leading-5">
                {t(
                  failure === "preview"
                    ? "content:audiobook.rss.previewFailed"
                    : "content:audiobook.rss.subscribeFailed",
                )}
              </p>
            </div>
          ) : null}

          {feedPreview ? (
            <section className="border-t border-border-strong pt-5">
              <div className="flex gap-4 pb-5 sm:gap-5">
                {feedPreview.cover_url ? (
                  <CachedImage
                    loading="eager"
                    src={resolveBackendResourceUrl(feedPreview.cover_url, {
                      accessTokenFallback: "never",
                    })}
                    alt=""
                    className="h-28 w-20 shrink-0 rounded-lg border border-border-default bg-surface-subtle object-cover shadow-soft sm:h-32 sm:w-[5.75rem]"
                  />
                ) : (
                  <div className="flex h-28 w-20 shrink-0 items-center justify-center rounded-lg border border-border-default bg-surface-subtle text-text-muted shadow-soft sm:h-32 sm:w-[5.75rem]">
                    <Book className="h-7 w-7" aria-hidden="true" />
                  </div>
                )}
                <div className="min-w-0 flex-1 py-0.5">
                  <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-text-muted">
                    {t("content:audiobook.rss.label")}
                  </p>
                  <h3 className="mt-2 line-clamp-2 text-lg font-bold leading-6 text-text-primary sm:text-xl">
                    {feedPreview.title}
                  </h3>
                  {feedPreview.author ? (
                    <p className="mt-1 line-clamp-1 text-sm text-text-secondary">
                      {feedPreview.author}
                    </p>
                  ) : null}
                  <p className="mt-3 text-xs font-semibold text-text-muted">
                    {t("content:audiobook.rss.chapterCount", {
                      count: feedPreview.chapter_count,
                      formattedCount: formatter.formatNumber(
                        feedPreview.chapter_count,
                      ),
                    })}
                  </p>
                </div>
              </div>

              <div className="border-t border-border-subtle py-4">
                <h4 className="mb-2 text-xs font-bold uppercase tracking-[0.12em] text-text-muted">
                  {t("content:audiobook.chapters")}
                </h4>
                <ol className="custom-scrollbar max-h-52 divide-y divide-border-subtle overflow-y-auto border-y border-border-subtle">
                  {feedPreview.chapters.slice(0, 12).map((chapter) => (
                    <li
                      key={chapter.preview_id}
                      className="flex items-start gap-3 px-3 py-2.5 text-sm"
                    >
                      <span className="w-6 shrink-0 pt-0.5 text-end font-mono text-[11px] text-text-muted">
                        {formatter.formatNumber(chapter.display_order + 1)}
                      </span>
                      <span className="min-w-0 flex-1 truncate font-medium text-text-secondary">
                        {chapter.title}
                      </span>
                    </li>
                  ))}
                </ol>
              </div>

              <div className="border-t border-border-subtle pt-4">
                <div className="flex items-start gap-3 text-text-muted">
                  <Info
                    className="mt-0.5 h-4 w-4 shrink-0"
                    aria-hidden="true"
                  />
                  <p className="text-xs leading-5">
                    {t("content:audiobook.rss.noAutomaticDownload")}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={Boolean(operation)}
                  onClick={() => void subscribe()}
                  className="mt-4 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-action-primary-bg px-4 text-sm font-semibold text-action-primary-fg transition-colors hover:bg-action-primary-bgHover focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-focus-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {operation === "subscribe" ? (
                    <Loader2
                      className="h-4 w-4 animate-spin"
                      aria-hidden="true"
                    />
                  ) : (
                    <Rss className="h-4 w-4" aria-hidden="true" />
                  )}
                  {t("content:audiobook.rss.confirmSubscribe")}
                </button>
              </div>
            </section>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}
