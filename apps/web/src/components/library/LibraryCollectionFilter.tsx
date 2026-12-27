import type { ReactNode } from "react";
import type { LibraryCatalogCollectionOption } from "@noquitlingo/shared";
import { useI18n } from "@noquitlingo/i18n/react";

export function LibraryCollectionFilter({
  action,
  activeCollectionKey,
  itemCount,
  onSelect,
  options,
}: {
  action?: ReactNode;
  activeCollectionKey: string | null;
  itemCount: number | null;
  onSelect: (collectionKey: string | null) => void;
  options: LibraryCatalogCollectionOption[];
}) {
  const { formatter, t } = useI18n();
  if (options.length === 0 && !action) return null;

  const formatCompactCount = (count: number) =>
    formatter.formatNumber(count, {
      maximumFractionDigits: 1,
      notation: "compact",
    });
  const buttonClass = (active: boolean) =>
    `inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-focus-ring/50 ${
      active
        ? "border-action-primary-border bg-action-primary-bg text-action-primary-fg hover:bg-action-primary-bgHover active:bg-action-primary-bgPressed"
        : "border-border-default bg-surface-card text-text-secondary hover:border-border-hover hover:bg-surface-cardHover hover:text-text-primary active:bg-action-secondary-bgHover"
    }`;

  return (
    <div
      className="mb-4 flex flex-wrap gap-2 sm:mb-5"
      role="group"
      aria-label={t("sources:library.collections.groupLabel")}
    >
      <button
        type="button"
        aria-pressed={activeCollectionKey == null}
        onClick={() => onSelect(null)}
        className={buttonClass(activeCollectionKey == null)}
      >
        <span>{t("sources:library.collections.all")}</span>
        <span aria-hidden="true" className="text-[10px] opacity-70">
          {itemCount === null ? "—" : formatCompactCount(itemCount)}
        </span>
      </button>
      {options.map((option) => (
        <button
          key={option.key}
          type="button"
          aria-pressed={activeCollectionKey === option.key}
          onClick={() => onSelect(option.key)}
          className={buttonClass(activeCollectionKey === option.key)}
          title={option.summary ?? option.label}
        >
          <span>{option.label}</span>
          <span aria-hidden="true" className="text-[10px] opacity-70">
            {formatCompactCount(option.count)}
          </span>
        </button>
      ))}
      {action}
    </div>
  );
}
