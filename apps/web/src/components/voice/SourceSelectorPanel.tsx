import { useI18n } from "@lumoralingo/i18n/react";

type BookOption = {
  code: string;
  name: string;
};

type BookRange = {
  start: number | null;
  end: number | null;
};

type SourceSelectorPanelProps = {
  bookRange: BookRange;
  books: BookOption[];
  epubFilename?: string;
  isEpubMode: boolean;
  isRssMode: boolean;
  rssUrl: string;
  selectedBook: string;
  onBookRangeChange: (range: BookRange) => void;
  onModeChange: (mode: "dictionary" | "epub" | "rss") => void;
  onRssUrlChange: (url: string) => void;
  onSelectedBookChange: (book: string) => void;
};

export function SourceSelectorPanel({
  books,
  epubFilename,
  isEpubMode,
  isRssMode,
  rssUrl,
  selectedBook,
  onBookRangeChange,
  onModeChange,
  onRssUrlChange,
  onSelectedBookChange,
}: SourceSelectorPanelProps) {
  const { formatter, t } = useI18n();
  return (
    <div className="mb-6 w-full max-w-xs space-y-4">
      <div>
        <label className="block text-xs uppercase text-text-muted mb-2 text-center font-bold">
          {t("voice:legacyPractice.source.contentSource")}
        </label>

        <div
          className="flex rounded-lg bg-surface-card p-1 mb-4"
          role="group"
          aria-label={t("voice:legacyPractice.source.contentSource")}
        >
          <button
            onClick={() => onModeChange("dictionary")}
            aria-pressed={!isRssMode && !isEpubMode}
            className={`flex-1 py-1.5 px-2 rounded text-xs font-medium transition-colors ${!isRssMode && !isEpubMode ? "bg-surface-raised text-text-primary shadow" : "text-text-muted hover:text-text-secondary"}`}
          >
            📖 {t("voice:legacyPractice.source.dictionary")}
          </button>
          <button
            onClick={() => onModeChange("epub")}
            aria-pressed={isEpubMode}
            className={`flex-1 py-1.5 px-2 rounded text-xs font-medium transition-colors ${isEpubMode ? "bg-action-info-bg/20 text-action-info-bg shadow" : "text-text-muted hover:text-text-secondary"}`}
          >
            📰 {t("voice:legacyPractice.source.epub")}
          </button>
          <button
            onClick={() => onModeChange("rss")}
            aria-pressed={isRssMode}
            className={`flex-1 py-1.5 px-2 rounded text-xs font-medium transition-colors ${isRssMode ? "bg-surface-raised text-text-primary shadow" : "text-text-muted hover:text-text-secondary"}`}
          >
            🌐 {t("voice:legacyPractice.source.feedLink")}
          </button>
        </div>

        {isEpubMode ? (
          <div className="animate-in fade-in slide-in-from-top-2 mb-4 p-3 rounded-lg bg-action-info-bg/5 border border-action-info-bg/20">
            <div className="text-xs text-action-info-bg mb-1 font-mono">
              📰 {t("voice:legacyPractice.source.economistEpub")}
            </div>
            <div className="text-xs text-text-muted">{epubFilename}</div>
            <div className="text-xs text-text-muted mt-1">
              {t("voice:legacyPractice.source.articleCountFull", {
                count: formatter.formatNumber(73),
              })}
            </div>
          </div>
        ) : null}

        {isRssMode ? (
          <div className="animate-in fade-in slide-in-from-top-2 mb-4">
            <label
              htmlFor="rss-url-input"
              className="block text-xs text-text-muted mb-1"
            >
              {t("voice:legacyPractice.source.feedLink")}
            </label>
            <input
              id="rss-url-input"
              type="text"
              value={rssUrl}
              onChange={(event) => onRssUrlChange(event.target.value)}
              placeholder="https://example.com/feed.xml"
              className="w-full bg-surface-card border-border text-text-secondary p-2 rounded text-sm focus:ring-2 focus:ring-status-success-fg/50 outline-none font-mono"
            />
            <div className="flex flex-wrap gap-2 mt-2">
              <button
                onClick={() =>
                  onRssUrlChange(
                    "https://rsshub.rssforever.com/economist/latest?mode=fulltext",
                  )
                }
                className="text-xs text-action-info-bg hover:underline"
              >
                📰 {t("voice:legacyPractice.source.economistFull")}
              </button>
              <button
                onClick={() =>
                  onRssUrlChange(
                    "https://rsshub.rssforever.com/nytimes/en?mode=fulltext",
                  )
                }
                className="text-xs text-action-info-bg hover:underline"
              >
                🗽 {t("voice:legacyPractice.source.nytFull")}
              </button>
              <button
                onClick={() =>
                  onRssUrlChange(
                    "https://rsshub.pseudoyu.com/economist/latest?mode=fulltext",
                  )
                }
                className="text-xs text-text-muted hover:underline"
              >
                {t("voice:legacyPractice.source.backupEconomist")}
              </button>
              <button
                onClick={() =>
                  onRssUrlChange(
                    "https://plink.anyfeeder.com/weixin/Economist_fans",
                  )
                }
                className="text-xs text-text-muted hover:underline"
              >
                {t("voice:legacyPractice.source.legacyEconomist")}
              </button>
            </div>
          </div>
        ) : null}

        {books.length > 0 ? (
          <>
            <label className="block text-xs uppercase text-text-muted mb-2 text-center mt-4">
              {t(
                isRssMode
                  ? "voice:legacyPractice.source.identifyVocabulary"
                  : "voice:legacyPractice.source.vocabularySource",
              )}
            </label>
            <select
              value={selectedBook}
              onChange={(event) => {
                onSelectedBookChange(event.target.value);
                onBookRangeChange({ start: null, end: null });
              }}
              className="w-full bg-surface-card border-border text-text-secondary p-3 rounded-lg text-sm focus:ring-2 focus:ring-status-success-fg/50 outline-none transition-all cursor-pointer appearance-none text-center font-mono"
            >
              <option value="">
                {t("voice:legacyPractice.source.randomMix")}
              </option>
              {books.map((book) => (
                <option key={book.code} value={book.code}>
                  {book.name}
                </option>
              ))}
            </select>
          </>
        ) : null}
      </div>
    </div>
  );
}
