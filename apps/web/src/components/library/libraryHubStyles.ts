const libraryHubPrimaryActionBaseClass =
  "inline-flex items-center justify-center rounded-full border border-action-primary-bg bg-action-primary-bg text-sm font-semibold text-action-primary-fg shadow-soft transition-colors hover:bg-action-primary-bgHover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring/60";

export const libraryHubPrimaryActionClass = `${libraryHubPrimaryActionBaseClass} h-11 w-11 shrink-0 sm:h-10 sm:w-auto sm:gap-2 sm:px-4`;

export const libraryHubLabeledActionClass = `${libraryHubPrimaryActionBaseClass} min-h-11 max-w-full gap-2 px-5 py-2`;

export const libraryPortraitGridClass =
  "grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] lg:gap-4";

export const libraryCoverPillClass =
  "absolute end-2 top-2 z-20 rounded-full border border-border-default bg-surface-card/95 text-text-primary shadow-soft";

export const libraryCoverPillButtonClass =
  "flex size-9 shrink-0 items-center justify-center rounded-full transition-colors enabled:hover:bg-surface-raisedHover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-default [@media(pointer:coarse)]:size-11";

export const libraryCoverQuickActionClass = `${libraryCoverPillClass} ${libraryCoverPillButtonClass}`;
