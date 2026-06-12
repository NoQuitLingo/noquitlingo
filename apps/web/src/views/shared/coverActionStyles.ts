export const coverOverlayActionButtonBaseClass =
  "inline-flex h-8 w-8 items-center justify-center rounded-full border shadow-sm backdrop-blur-sm transition-colors disabled:cursor-not-allowed disabled:opacity-80";

export const coverOverlayActionButtonDefaultClass =
  "border-action-primary-bg/55 bg-surface-inverse/65 text-text-inverse hover:bg-action-primary-bg/20";

export const coverOverlayActionButtonClass = `${coverOverlayActionButtonBaseClass} ${coverOverlayActionButtonDefaultClass}`;

export const coverOverlayActionMenuButtonClass = `${coverOverlayActionButtonBaseClass} border-border-default bg-surface-inverse/65 text-text-inverse hover:border-border-hover`;

export const coverOverlayActionStateClass = {
  busy:
    "border-action-primary-bg/55 bg-action-primary-bg/20 text-action-primary-bg",
  completed:
    "border-status-success-fg/70 bg-surface-card/85 text-status-success-fg ring-1 ring-status-success-fg/35 shadow-md shadow-status-success-fg/20",
  retry:
    "border-status-warning-fg/55 bg-status-warning-fg/15 text-status-warning-fg",
  unavailable: "border-border-default bg-surface-inverse/65 text-text-muted",
} as const;
