import { useCallback, useId } from "react";
import type { ReactNode, MouseEvent } from "react";
import { useI18n } from "@noquitlingo/i18n/react";
import { X } from "lucide-react";
import { createPortal } from "react-dom";
import { useModalFocus } from "../../hooks/useModalFocus";
import "./compactDialog.css";

export const DIALOG_ROOT_Z_INDEX = 120;
const DIALOG_ROOT_Z_CLASS = "z-[120]";

const dialogLayouts = {
  dialog: {
    backdrop: "bg-action-primary-bg/70 backdrop-blur-md",
    panel:
      "rounded-2xl border border-border bg-surface-card shadow-2xl shadow-text-primary/20 zoom-in-95",
    header: "gap-4 border-b border-border p-5",
    heading: "text-xl font-semibold tracking-tight",
    close: "p-2",
    body: "p-6",
    content: "leading-relaxed text-text-secondary",
    footer:
      "gap-3 rounded-b-2xl border-t border-border bg-surface-raised/80 p-5",
  },
  "responsive-sheet": {
    backdrop:
      "bg-[rgb(var(--color-overlay-scrim-rgb)_/_0.55)] backdrop-blur-sm",
    panel:
      "overflow-hidden rounded-t-[28px] border border-border-subtle bg-surface-raised shadow-2xl outline-none slide-in-from-bottom-4 sm:rounded-[28px] sm:zoom-in-95",
    header: "gap-4 border-b border-border-subtle px-5 py-4 sm:px-6 sm:py-5",
    heading:
      "font-serif text-[22px] font-bold leading-7 tracking-tight sm:text-2xl",
    close: "flex h-11 w-11 items-center justify-center bg-surface-subtle",
    body: "px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-5 sm:px-6 sm:pb-6",
    content: "leading-relaxed text-text-secondary",
    footer:
      "gap-3 border-t border-border-subtle bg-surface-card px-5 py-4 sm:px-6",
  },
  compact: {
    backdrop:
      "compact-dialog-backdrop backdrop-blur-[5px] backdrop-saturate-[.8]",
    panel:
      "compact-dialog-panel bg-surface-card font-sans outline-none [overflow-wrap:anywhere]",
    header: "shrink-0 gap-2 pe-12 ps-5 pt-[22px] sm:ps-[26px] sm:pt-6",
    heading:
      "text-pretty font-sans text-[19px] font-semibold leading-6 tracking-tight",
    close:
      "absolute end-2 top-2 grid size-[34px] place-items-center sm:end-3 sm:top-3 [&>svg]:size-[18px]",
    // Keep focus outlines inside the scroll area without changing the gaps.
    body: "mt-1 scroll-py-1 overscroll-contain px-5 py-1 sm:px-[26px]",
    content:
      "compact-dialog-copy text-pretty text-[15px] leading-[21px] tracking-[-0.012em]",
    footer:
      "compact-dialog-actions shrink-0 flex-wrap gap-2 px-5 pb-5 pt-4 sm:px-6 sm:pb-[22px] sm:pt-5",
  },
};

interface DialogProps {
  isOpen: boolean;
  onClose: () => void;
  title?: ReactNode;
  description?: ReactNode;
  headerLeading?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  notice?: ReactNode;
  maxWidth?: string;
  closeDisabled?: boolean;
  presentation?: keyof typeof dialogLayouts;
}

interface DialogButtonProps {
  children: ReactNode;
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
  variant?: "primary" | "danger" | "secondary" | "tonal" | "ghost";
  disabled?: boolean;
}

interface ConfirmDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
  title: ReactNode;
  message: ReactNode;
  confirmText?: ReactNode;
  cancelText?: ReactNode;
  /** Override only when an explicit decline differs from dismissal. */
  onCancel?: () => void;
  confirmVariant?: "primary" | "danger";
  confirmDisabled?: boolean;
  cancelDisabled?: boolean;
}

export const Dialog = ({
  isOpen,
  onClose,
  title,
  description,
  headerLeading,
  children,
  footer,
  notice,
  maxWidth,
  closeDisabled = false,
  presentation = "dialog",
}: DialogProps) => {
  const { t } = useI18n();
  const titleId = useId();
  const descriptionId = useId();
  const layout = dialogLayouts[presentation];
  const isResponsiveSheet = presentation === "responsive-sheet";
  const isCompact = presentation === "compact";
  const width = maxWidth ?? (isCompact ? "max-w-[428px]" : "max-w-md");
  const describeBody =
    isCompact && !description && typeof children === "string";
  // Leave space for the floating notice even before it appears, so showing it
  // doesn't resize the dialog or cover its footer in a short window.
  const dialogHeight = isResponsiveSheet
    ? "max-h-[92dvh]"
    : notice === undefined
      ? "max-h-[90vh]"
      : "max-h-[min(90dvh,max(18rem,calc(100dvh-12rem)))]";
  const handleClose = useCallback(() => {
    if (!closeDisabled) onClose();
  }, [closeDisabled, onClose]);
  const dialogRef = useModalFocus<HTMLDivElement>({
    open: isOpen,
    onClose: handleClose,
    closeDisabled,
  });

  if (!isOpen) return null;

  return createPortal(
    <div
      data-noquitlingo-dialog-root="true"
      className={`fixed inset-0 ${DIALOG_ROOT_Z_CLASS} flex justify-center ${
        isResponsiveSheet
          ? "items-end sm:items-center sm:p-4"
          : "items-center p-4"
      }`}
    >
      <div
        className={`absolute inset-0 transition-opacity ${layout.backdrop}`}
        onClick={handleClose}
        aria-hidden="true"
      />

      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title ? undefined : t("common:a11y.dialog")}
        aria-labelledby={title ? titleId : undefined}
        aria-describedby={
          description || describeBody ? descriptionId : undefined
        }
        data-dialog-presentation={presentation}
        tabIndex={-1}
        className={`relative flex w-full flex-col opacity-100 animate-in fade-in duration-200 ${width} ${dialogHeight} ${layout.panel}`}
      >
        <div className={`flex items-center justify-between ${layout.header}`}>
          {headerLeading}
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className={`text-text-primary ${layout.heading}`}>
              {title}
            </h2>
            {description ? (
              <p
                id={descriptionId}
                className="mt-1 text-sm leading-5 text-text-secondary"
              >
                {description}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={handleClose}
            disabled={closeDisabled}
            className={`shrink-0 rounded-full text-text-muted transition-colors hover:bg-surface-raisedHover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg disabled:cursor-not-allowed disabled:opacity-50 ${layout.close}`}
            aria-label={t("common:a11y.closeDialog")}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div
          className={`custom-scrollbar min-h-0 flex-1 overflow-y-auto ${layout.body}`}
        >
          <div
            id={describeBody ? descriptionId : undefined}
            className={layout.content}
          >
            {children}
          </div>
        </div>

        {footer ? (
          <div className={`flex justify-end ${layout.footer}`}>{footer}</div>
        ) : null}
        {notice ? (
          <div className="pointer-events-none fixed inset-x-4 bottom-[max(1rem,env(safe-area-inset-bottom,0px))] z-10 flex justify-center lg:inset-x-auto lg:bottom-6 lg:end-6">
            {notice}
          </div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
};

export const DialogButton = ({
  children,
  onClick,
  variant = "primary",
  disabled = false,
}: DialogButtonProps) => {
  const variants: Record<NonNullable<DialogButtonProps["variant"]>, string> = {
    primary:
      "bg-action-primary-bg text-action-primary-fg enabled:hover:bg-action-primary-bgHover enabled:active:bg-action-primary-bgPressed",
    danger:
      "bg-action-destructive-bgHover text-action-destructive-fg enabled:hover:bg-action-destructive-bgPressed enabled:active:bg-action-destructive-bgPressed",
    tonal:
      "border border-border bg-action-secondary-bg text-action-secondary-fg enabled:hover:bg-action-secondary-bgHover enabled:active:bg-action-secondary-bgPressed",
    secondary:
      "border border-border-input bg-surface-card text-text-primary enabled:hover:bg-surface-raisedHover enabled:active:bg-action-secondary-bgHover",
    ghost:
      "bg-transparent text-text-primary enabled:hover:bg-surface-raisedHover enabled:active:bg-action-secondary-bgHover",
  };

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`
                inline-flex h-9 items-center gap-1.5 px-4 py-2 rounded-md text-sm font-medium transition-colors
                focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-focus-ring/50
                disabled:pointer-events-none disabled:opacity-50
                ${variants[variant]}
            `}
    >
      {children}
    </button>
  );
};

export const ConfirmDialog = ({
  isOpen,
  onClose,
  onConfirm,
  title,
  message,
  confirmText,
  cancelText,
  onCancel = onClose,
  confirmVariant = "primary",
  confirmDisabled = false,
  cancelDisabled = confirmDisabled,
}: ConfirmDialogProps) => {
  const { t } = useI18n();
  const destructive = confirmVariant === "danger";
  const actions = (
    <>
      <DialogButton
        variant={destructive ? "tonal" : "ghost"}
        onClick={onCancel}
        disabled={cancelDisabled}
      >
        {cancelText ?? t("common:actions.cancel")}
      </DialogButton>
      <DialogButton
        variant={confirmVariant}
        disabled={confirmDisabled}
        onClick={() => {
          void onConfirm();
        }}
      >
        {confirmText ?? t("common:actions.confirm")}
      </DialogButton>
    </>
  );

  return (
    <Dialog
      presentation="compact"
      isOpen={isOpen}
      onClose={onClose}
      title={title}
      closeDisabled={cancelDisabled}
      footer={
        destructive ? (
          <div className="compact-dialog-pair">{actions}</div>
        ) : (
          actions
        )
      }
    >
      {message}
    </Dialog>
  );
};
