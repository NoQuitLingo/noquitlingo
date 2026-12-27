import { useI18n } from "@noquitlingo/i18n/react";
import { Heart, Trash2 } from "lucide-react";
import {
  LibraryCoverMenu,
  type LibraryCoverMenuAction,
} from "../../components/library/LibraryCoverMenu";

export function AudiobookShelfMenu({
  title,
  favorite,
  canUnsubscribe,
  onToggleFavorite,
  onRemove,
}: {
  title: string;
  favorite: boolean;
  canUnsubscribe: boolean;
  onToggleFavorite: () => void;
  onRemove?: () => void;
}) {
  const { t } = useI18n();
  const actions: LibraryCoverMenuAction[] = [
    {
      id: "favorite",
      label: t(
        favorite
          ? "content:audiobook.removeFavoriteA11y"
          : "content:audiobook.addFavoriteA11y",
        { title },
      ),
      pressed: favorite,
      icon: (
        <Heart
          className="size-4"
          fill={favorite ? "currentColor" : "none"}
          aria-hidden="true"
        />
      ),
      onSelect: onToggleFavorite,
    },
  ];
  if (onRemove) {
    actions.push({
      id: "remove",
      label: t(
        canUnsubscribe
          ? "content:audiobook.unsubscribeA11y"
          : "content:libraryRemoval.a11y",
        { title },
      ),
      icon: <Trash2 className="size-4" aria-hidden="true" />,
      destructive: true,
      onSelect: onRemove,
    });
  }
  return (
    <LibraryCoverMenu
      label={t("content:audiobook.openOptionsA11y", { title })}
      actions={actions}
      className="transition-transform duration-300 group-hover:-translate-y-1"
    />
  );
}
