export const authHeadingClass =
  "min-w-0 break-words font-serif text-2xl font-bold leading-8 tracking-tight text-text-primary sm:text-[28px] sm:leading-[37px]";

export const authInputBaseClass =
  "block w-full min-w-0 border py-2.5 text-base text-text-primary transition-colors placeholder:text-text-secondary enabled:hover:border-border-hover focus:border-border-focus focus:outline-none focus:ring-2 focus:ring-focus-ring aria-[invalid=true]:!border-status-error-fg disabled:bg-action-secondary-bg";

export const authInputClass = `${authInputBaseClass} min-h-12 rounded-xl border-border-input bg-surface-card px-3`;

export const authSubmitBaseClass =
  "inline-flex w-full items-center justify-center gap-2 bg-action-primary-bg px-4 py-2.5 text-center text-action-primary-fg transition-colors enabled:hover:bg-action-primary-bgHover enabled:active:bg-action-primary-bgPressed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface-card disabled:cursor-not-allowed";

export const authSubmitClass = `${authSubmitBaseClass} min-h-12 rounded-xl text-base font-semibold disabled:bg-action-secondary-bg disabled:text-text-secondary`;

export const authTextActionClass =
  "inline-flex min-h-11 items-center rounded-md px-2 text-base font-semibold text-text-link underline decoration-1 underline-offset-4 hover:text-text-linkHover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-not-allowed disabled:text-text-secondary disabled:no-underline disabled:hover:text-text-secondary";
