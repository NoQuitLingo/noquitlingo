import { useI18n } from "@lumoralingo/i18n/react";

import { libraryPortraitGridClass } from "../../components/library/libraryHubStyles";

export function SourceShelfSkeleton({ count = 12 }: { count?: number }) {
  return (
    <div aria-hidden="true" className={libraryPortraitGridClass}>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="motion-safe:animate-pulse">
          <div className="aspect-[2/3] rounded-xl border border-border-default bg-surface-raised" />
          <div className="mt-2 flex min-h-10 flex-col gap-2 sm:mt-3">
            <div className="h-3 w-4/5 rounded bg-surface-raised" />
            <div className="h-3 w-3/5 rounded bg-surface-raised" />
          </div>
          <div className="mt-1 h-3 w-2/5 rounded bg-surface-raised" />
        </div>
      ))}
    </div>
  );
}

export function SourceLibraryLoadingPanel() {
  const { t } = useI18n();
  return (
    <div role="status" aria-label={t("sources:library.loading.sources")}>
      <div aria-hidden="true" className="mb-4 space-y-3 sm:mb-5">
        <div className="h-12 rounded-full bg-surface-raised motion-safe:animate-pulse" />
        <div className="h-8 w-1/3 rounded-full bg-surface-raised motion-safe:animate-pulse" />
      </div>
      <SourceShelfSkeleton />
    </div>
  );
}
