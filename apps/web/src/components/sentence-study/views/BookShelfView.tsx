/**
 * BookShelfView - Book Selection Grid
 * Shows all available EPUB books for Sentence Study
 */
import { useI18n } from "@lumoralingo/i18n/react";
import { BackChevronIcon } from "../../ui/DirectionalIcons";
import { BookOpen, Loader2, GraduationCap } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { usePodcast } from "../../../context/PodcastContext";
import { navigateBackOr } from "../../../utils/navigation";

interface BookItem {
  filename?: string;
  id?: string;
  title: string;
  size_bytes: number;
}

interface BookShelfViewProps {
  books?: BookItem[];
  loading?: boolean;
  onSelectBook: (bookId: string) => void;
}

const BookShelfView = ({
  books = [],
  loading = false,
  onSelectBook,
}: BookShelfViewProps) => {
  const { currentEpisode } = usePodcast();
  const { t, formatter } = useI18n();
  const navigate = useNavigate();

  return (
    <div className="relative flex h-safe-viewport-titlebar flex-col overflow-hidden bg-surface-canvas font-sans text-text-primary">
      {/* Background Ambience */}
      <div className="fixed inset-0 pointer-events-none bg-gradient-to-b from-surface-raised via-surface-card to-surface-canvas" />
      <div className="fixed inset-0 opacity-30 pointer-events-none">
        <div className="absolute top-0 left-1/4 w-[600px] h-[600px] bg-gradient-radial from-action-primary-bg/15 via-transparent to-transparent blur-3xl" />
        <div className="absolute bottom-0 right-1/4 w-[800px] h-[800px] bg-gradient-radial from-action-secondary-bg/15 via-transparent to-transparent blur-3xl" />
      </div>
      <div
        className="fixed inset-0 opacity-[0.02] pointer-events-none"
        style={{
          backgroundImage: `linear-gradient(color-mix(in srgb, var(--color-border-default) 50%, transparent) 1px, transparent 1px), linear-gradient(90deg, color-mix(in srgb, var(--color-border-default) 50%, transparent) 1px, transparent 1px)`,
          backgroundSize: "80px 80px",
        }}
      />

      <header className="relative z-10 flex h-16 items-center border-b border-border-default bg-surface-canvas/90 px-6 backdrop-blur-xl md:px-8">
        <button
          type="button"
          onClick={() => navigateBackOr(navigate)}
          aria-label={t("learning:sentenceStudy.library.back")}
          className="w-10 h-10 rounded-full flex items-center justify-center bg-surface-card border border-border text-text-muted hover:text-text-primary hover:bg-surface-raisedHover transition-all group me-4"
        >
          <BackChevronIcon className="w-5 h-5 transition-transform ltr:group-hover:-translate-x-0.5 rtl:group-hover:translate-x-0.5" />
        </button>
        <div className="me-3 rounded-lg border border-action-primary-bg/25 bg-action-primary-bg p-2">
          <GraduationCap className="w-5 h-5 text-text-inverse" />
        </div>
        <h1 className="text-sm font-bold uppercase tracking-widest text-text-primary">
          {t("learning:sentenceStudy.library.pageTitle")}
        </h1>
      </header>

      <main
        className={`relative z-10 flex-1 min-h-0 overflow-y-auto overscroll-y-contain custom-scrollbar p-6 md:p-12 ${currentEpisode ? "pb-32" : ""}`}
      >
        <div className="max-w-4xl mx-auto">
          <div className="mb-8">
            <h2 className="mb-2 text-3xl font-serif font-bold text-text-primary">
              {t("learning:sentenceStudy.library.bookshelfTitle")}
            </h2>
            <p className="text-sm font-mono uppercase tracking-wider text-text-muted">
              {t("learning:sentenceStudy.library.description")}
            </p>
          </div>

          {loading ? (
            <div className="flex flex-col items-center justify-center py-24 gap-4">
              <Loader2 className="w-10 h-10 animate-spin text-action-primary-bg" />
              <span className="text-xs font-mono uppercase tracking-widest text-text-muted">
                {t("learning:sentenceStudy.library.loading")}
              </span>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {books.map((book, i) => (
                <button
                  key={i}
                  onClick={() => onSelectBook(book.id || book.filename || "")}
                  className="group relative text-start p-6 border border-border bg-surface-card hover:bg-surface-raisedHover hover:border-action-primary-bg/30 transition-all rounded-2xl flex flex-col h-full overflow-hidden hover:shadow-card hover:-translate-y-1"
                  disabled={!book.id && !book.filename}
                >
                  <div className="absolute inset-0 bg-gradient-to-br from-action-primary-bg/5 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-500 pointer-events-none" />

                  <div className="w-12 h-12 rounded-xl bg-surface-card border border-border flex items-center justify-center mb-6 group-hover:bg-action-primary-bg/10 group-hover:border-action-primary-bg/20 transition-colors">
                    <BookOpen className="w-6 h-6 text-text-secondary group-hover:text-action-primary-bg transition-colors" />
                  </div>

                  <h3 className="font-serif text-xl text-text-primary group-hover:text-action-primary-bg mb-3 line-clamp-2 leading-tight transition-colors">
                    {book.title}
                  </h3>

                  <div className="mt-auto pt-4 flex items-center justify-between text-[10px] font-mono uppercase tracking-widest text-text-muted group-hover:text-text-secondary transition-colors border-t border-border">
                    <span>
                      {t("learning:sentenceStudy.library.epubFormat")}
                    </span>
                    <span>{formatter.formatFileSize(book.size_bytes)}</span>
                  </div>
                </button>
              ))}

              {books.length === 0 && (
                <div className="col-span-full flex flex-col items-center justify-center py-24 border border-dashed border-border rounded-3xl">
                  <p className="text-text-muted font-mono mb-4">
                    {t("learning:sentenceStudy.library.empty")}
                  </p>
                  <button className="px-6 py-2 bg-surface-card hover:bg-surface-raisedHover border border-border rounded-lg text-xs font-bold uppercase tracking-wider transition-all">
                    {t("learning:sentenceStudy.library.refresh")}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
};

export default BookShelfView;
