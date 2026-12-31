import { useI18n } from "@noquitlingo/i18n/react";
import { BookOpen, Headphones, Images } from "lucide-react";
import { NavLink } from "react-router-dom";
import { featureReleaseStatus } from "@noquitlingo/shared/feature-release";
import { useFeatureEnabled } from "../../hooks/useFeatureEnabled";
import { SavedDeviceComic } from "../../views/comic/SavedDeviceComic";

export type LibraryCategoryId = "books" | "audiobooks" | "comics";

const LIBRARY_CATEGORIES = [
  {
    id: "books",
    icon: BookOpen,
    messageId: "navigation:dashboard.collections.reading.title",
    path: "/library",
  },
  {
    id: "audiobooks",
    icon: Headphones,
    messageId: "navigation:dashboard.collections.audiobook.title",
    path: "/audiobook",
  },
  {
    id: "comics",
    icon: Images,
    messageId: "navigation:dashboard.collections.visualReading.title",
    path: "/comic",
  },
] as const;

export function LibraryCategoryNav({
  activeCategory,
}: {
  activeCategory: LibraryCategoryId;
}) {
  const { t } = useI18n();
  const comicsEnabled = useFeatureEnabled("comics");

  return (
    <nav
      aria-label={t("navigation:tabs.library")}
      data-testid="library-category-nav"
      className="relative z-40 shrink-0 border-b border-border-default bg-surface-canvas/95 backdrop-blur-xl"
    >
      <div className="no-scrollbar mx-auto flex w-full max-w-7xl items-center gap-0.5 overflow-x-auto px-4 pt-3 sm:gap-1 sm:px-6 sm:pt-4 lg:px-8">
        {LIBRARY_CATEGORIES.filter(
          (category) => category.id !== "comics" || comicsEnabled,
        ).map((category) => {
          const Icon = category.icon;
          const active = category.id === activeCategory;
          return (
            <NavLink
              key={category.id}
              to={category.path}
              aria-current={active ? "page" : undefined}
              className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-focus-ring/50 sm:gap-2 sm:px-4 sm:py-3 ${
                active
                  ? "border-action-primary-bg text-action-primary-bg"
                  : "rounded-t-lg border-transparent text-text-muted hover:text-text-primary hover:bg-surface-cardHover"
              }`}
            >
              <Icon className="h-3.5 w-3.5 sm:h-4 sm:w-4" aria-hidden="true" />
              <span>
                {category.id === "comics" &&
                featureReleaseStatus.comics === "beta"
                  ? t("settings:betaFeatures.label", {
                      title: t(category.messageId),
                    })
                  : t(category.messageId)}
              </span>
            </NavLink>
          );
        })}
        {!comicsEnabled && window.noQuitLingoDesktop?.comicOcr && (
          <SavedDeviceComic>
            {({ itemId, title }) => (
              <NavLink
                to={`/comic/${encodeURIComponent(itemId)}`}
                className="inline-flex max-w-64 shrink-0 items-center gap-1.5 px-3 py-2 text-sm font-semibold text-text-secondary hover:text-text-primary"
              >
                <Images className="h-4 w-4 shrink-0" />
                <bdi className="truncate">
                  {title || t("content:comic.untitled")}
                </bdi>
              </NavLink>
            )}
          </SavedDeviceComic>
        )}
      </div>
    </nav>
  );
}
