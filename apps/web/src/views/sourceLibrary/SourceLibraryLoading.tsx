import { useI18n } from "@lumoralingo/i18n/react";
import {
  LibraryHubContent,
  LibraryHubShell,
  LibraryHubToolbar,
} from "../../components/library/LibraryHubShell";
import { SourceLibraryLoadingPanel } from "./SourceShelfSkeleton";

/** Keep navigation/titlebar chrome while the lazy Books module is loading. */
export function SourceLibraryLoading() {
  const { t } = useI18n();
  return (
    <LibraryHubShell activeCategory="books">
      <div className="relative min-h-0 flex-1 overflow-y-auto overscroll-y-contain">
        <LibraryHubContent
          title={t("sources:library.title")}
          className="pb-[calc(5rem+env(safe-area-inset-bottom,0px))] md:pb-12"
        >
          <LibraryHubToolbar
            summary={
              <span
                aria-hidden="true"
                className="block h-4 w-36 rounded-full bg-surface-raised motion-safe:animate-pulse"
              />
            }
            search={
              <span
                aria-hidden="true"
                className="block h-10 w-full rounded-full bg-surface-raised motion-safe:animate-pulse"
              />
            }
            actions={
              <>
                <span
                  aria-hidden="true"
                  className="block h-10 w-28 rounded-full bg-surface-raised motion-safe:animate-pulse"
                />
                <span
                  aria-hidden="true"
                  className="block h-10 w-10 rounded-full bg-surface-raised motion-safe:animate-pulse"
                />
              </>
            }
          />
          <SourceLibraryLoadingPanel />
        </LibraryHubContent>
      </div>
    </LibraryHubShell>
  );
}
