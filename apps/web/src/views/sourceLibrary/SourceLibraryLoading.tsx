import { useI18n } from "@lumoralingo/i18n/react";
import AppTopNav from "../../components/layout/AppTopNav";
import { LibraryCategoryNav } from "../../components/library/LibraryCategoryNav";
import { SourceLibraryLoadingPanel } from "./SourceShelfSkeleton";

/** Keep navigation/titlebar chrome while the lazy Books module is loading. */
export function SourceLibraryLoading() {
  const { t } = useI18n();
  return (
    <div className="relative flex h-safe-viewport flex-col overflow-hidden bg-surface-canvas font-sans text-text-primary">
      <AppTopNav activeTab="library" />
      <LibraryCategoryNav activeCategory="books" />
      <div className="relative min-h-0 flex-1 overflow-y-auto overscroll-y-contain">
        <main className="relative z-10 mx-auto w-full max-w-7xl px-3 py-4 pb-[calc(5rem+env(safe-area-inset-bottom,0px))] sm:px-4 md:px-8 md:py-7 md:pb-12">
          <header className="mb-3 flex items-start justify-between gap-3 sm:mb-4 lg:mb-5 lg:items-end">
            <h1 className="text-[1.8rem] font-serif font-bold leading-none text-text-primary sm:text-3xl md:text-4xl">
              {t("sources:library.title")}
            </h1>
            <div
              aria-hidden="true"
              className="h-11 w-11 rounded-full bg-surface-raised sm:h-10 sm:w-28"
            />
          </header>
          <SourceLibraryLoadingPanel />
        </main>
      </div>
    </div>
  );
}
