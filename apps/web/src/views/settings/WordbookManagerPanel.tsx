import type { ChangeEvent } from "react";
import { Check, FileUp, RefreshCw, Trash2 } from "lucide-react";
import { useI18n } from "@lumoralingo/i18n/react";

import type { WordbookSummary } from "../../api/userSettings";
import { SettingsRow } from "./SettingsControls";

type WordbookManagerPanelProps = {
  mode: "mobile" | "desktop";
  wordbooks: WordbookSummary[];
  listState: "loading" | "unavailable" | "ready";
  message: string;
  importBusy: boolean;
  refreshBusy: boolean;
  toggleBusy: boolean;
  deleteBusy: boolean;
  onImportFile: (event: ChangeEvent<HTMLInputElement>) => void;
  onRefresh: () => void | Promise<void>;
  onToggleActive: (wordbookId: number) => void | Promise<void>;
  onRequestDelete: (wordbook: WordbookSummary) => void;
};

export const WordbookManagerPanel = ({
  mode,
  wordbooks,
  listState,
  message,
  importBusy,
  refreshBusy,
  toggleBusy,
  deleteBusy,
  onImportFile,
  onRefresh,
  onToggleActive,
  onRequestDelete,
}: WordbookManagerPanelProps) => {
  const { formatter, t } = useI18n();
  const isDesktop = mode === "desktop";
  const topActionBusy = importBusy || refreshBusy;
  const deleteActionBusy = importBusy || deleteBusy;

  const renderActiveCheckbox = (book: WordbookSummary) => (
    <button
      type="button"
      role="checkbox"
      aria-checked={book.is_active}
      aria-label={t("settings:wordbooks.label", { name: book.name })}
      onClick={() => {
        if (toggleBusy) {
          return;
        }
        void onToggleActive(book.id);
      }}
      className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border transition-colors ${
        book.is_active
          ? "border-text-primary bg-text-primary text-text-inverse"
          : "border-border-default bg-surface-card text-transparent"
      }`}
    >
      {book.is_active ? <Check className="h-4 w-4" /> : null}
    </button>
  );

  const content = (
    <div className={isDesktop ? "w-full space-y-3" : "space-y-3"}>
      <div className="flex gap-2">
        <label
          className={`inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-lg border px-3 text-sm font-medium transition-colors ${
            topActionBusy
              ? "cursor-not-allowed border-border bg-surface-card/70 text-text-muted"
              : "cursor-pointer border-border bg-surface-card text-text-primary hover:bg-surface-raisedHover"
          }`}
        >
          <FileUp className="h-4 w-4" />
          {importBusy
            ? t("settings:wordbooks.working")
            : t("settings:wordbooks.importFile")}
          <input
            type="file"
            accept=".txt,.csv,text/plain,text/csv"
            onChange={onImportFile}
            disabled={topActionBusy}
            className="hidden"
          />
        </label>
        <button
          type="button"
          aria-label={t("settings:wordbooks.refresh")}
          onClick={() => {
            void onRefresh();
          }}
          disabled={topActionBusy}
          className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-border bg-surface-card transition hover:bg-surface-raisedHover disabled:cursor-not-allowed disabled:opacity-60 ${
            isDesktop
              ? "text-text-primary"
              : "text-text-muted hover:text-text-primary"
          }`}
        >
          <RefreshCw
            className={`h-4 w-4 ${refreshBusy ? "animate-spin" : ""}`}
          />
        </button>
      </div>

      <div
        className={
          isDesktop
            ? "rounded-lg border border-border bg-surface-raised/30 overflow-hidden"
            : "overflow-hidden rounded-lg border border-border bg-surface-canvas"
        }
      >
        {listState !== "ready" ? (
          <div role="status" className="px-3 py-3 text-sm text-text-muted">
            {listState === "loading"
              ? t("common:status.loading")
              : t("settings:wordbooks.loadError")}
          </div>
        ) : wordbooks.length === 0 ? (
          <div className="px-3 py-3 text-sm text-text-muted">
            {t("settings:wordbooks.empty")}
          </div>
        ) : (
          <div
            className={
              isDesktop
                ? "max-h-64 overflow-y-auto divide-y divide-border"
                : "divide-y divide-border"
            }
          >
            {wordbooks.map((book) => (
              <div
                key={book.id}
                className={
                  isDesktop
                    ? "px-3 py-2.5 flex items-center gap-3"
                    : "flex items-center gap-3 px-3 py-3"
                }
              >
                <div className="min-w-0 flex-1">
                  <div
                    className={`truncate text-sm text-text-primary ${
                      isDesktop ? "" : "font-medium"
                    }`}
                  >
                    {book.name}
                  </div>
                  <div className="text-xs text-text-muted">
                    {t("settings:wordbooks.entries", {
                      count: book.entry_count,
                      formattedCount: formatter.formatNumber(book.entry_count),
                    })}
                  </div>
                </div>
                {isDesktop ? (
                  <div className="flex items-center gap-2 shrink-0">
                    {renderActiveCheckbox(book)}
                    <DeleteWordbookButton
                      book={book}
                      disabled={deleteActionBusy}
                      onRequestDelete={onRequestDelete}
                    />
                  </div>
                ) : (
                  <>
                    {renderActiveCheckbox(book)}
                    <DeleteWordbookButton
                      book={book}
                      disabled={deleteActionBusy}
                      onRequestDelete={onRequestDelete}
                    />
                  </>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {message ? (
        <div className="text-xs text-action-primary-bg">{message}</div>
      ) : null}
    </div>
  );

  if (!isDesktop) {
    return (
      <div className="space-y-3 rounded-xl border border-border bg-surface-raised/30 p-4">
        {content}
      </div>
    );
  }

  return (
    <SettingsRow
      title={t("settings:wordbooks.title")}
      description=""
      contentMode="full"
    >
      {content}
    </SettingsRow>
  );
};

const DeleteWordbookButton = ({
  book,
  disabled,
  onRequestDelete,
}: {
  book: WordbookSummary;
  disabled: boolean;
  onRequestDelete: (wordbook: WordbookSummary) => void;
}) => {
  const { t } = useI18n();
  return (
    <button
      type="button"
      aria-label={t("settings:wordbooks.deleteNamed", { name: book.name })}
      onClick={() => onRequestDelete(book)}
      disabled={disabled}
      className="inline-flex h-8 w-8 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-status-error-fg/10 hover:text-status-error-fg disabled:cursor-not-allowed disabled:opacity-60"
    >
      <Trash2 className="h-4 w-4" />
    </button>
  );
};
