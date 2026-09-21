import { useI18n } from "@lumoralingo/i18n/react";
import { BookOpen, Headphones, Images, Radio } from "lucide-react";
import { NavLink } from "react-router-dom";

export type LibraryCategoryId = "books" | "audiobooks" | "podcasts" | "comics";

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
    id: "podcasts",
    icon: Radio,
    messageId: "navigation:dashboard.collections.podcast.title",
    path: "/podcast",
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

  return (
    <nav
      aria-label={t("navigation:tabs.library")}
      data-testid="library-category-nav"
      className="relative z-40 shrink-0 border-b border-border-default bg-surface-canvas/95 px-3 backdrop-blur-xl sm:px-5 lg:px-10"
    >
      <div className="no-scrollbar mx-auto flex w-full max-w-6xl gap-1 overflow-x-auto py-2">
        {LIBRARY_CATEGORIES.map((category) => {
          const Icon = category.icon;
          const active = category.id === activeCategory;
          return (
            <NavLink
              key={category.id}
              to={category.path}
              aria-current={active ? "page" : undefined}
              className={`inline-flex min-h-10 shrink-0 items-center gap-2 rounded-full px-3.5 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-focus-ring/50 sm:px-4 ${
                active
                  ? "bg-action-primary-bg text-action-primary-fg shadow-accent"
                  : "text-text-muted hover:bg-surface-raisedHover hover:text-text-primary"
              }`}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              <span>{t(category.messageId)}</span>
            </NavLink>
          );
        })}
      </div>
    </nav>
  );
}
