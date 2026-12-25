import { useCallback, useId } from "react";
import type { ReactNode, MouseEvent } from "react";
import { useI18n } from "@noquitlingo/i18n/react";
import { X } from "lucide-react";
import { createPortal } from "react-dom";
import { useModalFocus } from "../../hooks/useModalFocus";

export const DIALOG_ROOT_Z_INDEX = 120;
const DIALOG_ROOT_Z_CLASS = "z-[120]";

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
  presentation?: "dialog" | "responsive-sheet";
}

interface DialogButtonProps {
  children: ReactNode;
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
  variant?: "primary" | "danger" | "secondary" | "ghost";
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
  maxWidth = "max-w-md",
  closeDisabled = false,
  presentation = "dialog",
}: DialogProps) => {
  const { t } = useI18n();
  const titleId = useId();
  const descriptionId = useId();
  const isResponsiveSheet = presentation === "responsive-sheet";
  // Leave space for the floating notice even before it appears, so showing it
  // doesn't resize the dialog or cover its footer in a short window.
  const dialogHeight =
    notice === undefined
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
        className={`absolute inset-0 transition-opacity ${
          isResponsiveSheet
            ? "bg-text-primary/55 backdrop-blur-sm"
            : "bg-action-primary-bg/70 backdrop-blur-md"
        }`}
        onClick={handleClose}
        aria-hidden="true"
      />

      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title ? undefined : t("common:a11y.dialog")}
        aria-labelledby={title ? titleId : undefined}
        aria-describedby={description ? descriptionId : undefined}
        data-dialog-presentation={presentation}
        tabIndex={-1}
        className={`relative flex w-full ${maxWidth} flex-col shadow-2xl opacity-100 animate-in fade-in duration-200 ${
          isResponsiveSheet
            ? "max-h-[92dvh] overflow-hidden rounded-t-[28px] border border-border-subtle bg-surface-raised outline-none slide-in-from-bottom-4 sm:rounded-[28px] sm:zoom-in-95"
            : `${dialogHeight} rounded-2xl border border-border bg-surface-card shadow-text-primary/20 zoom-in-95`
        }`}
      >
        <div
          className={`flex items-center justify-between gap-4 border-b ${
            isResponsiveSheet
              ? "border-border-subtle px-5 py-4 sm:px-6 sm:py-5"
              : "border-border p-5"
          }`}
        >
          {headerLeading}
          <div className="min-w-0 flex-1">
            <h2
              id={titleId}
              className={
                isResponsiveSheet
                  ? "font-serif text-[22px] font-bold leading-7 tracking-tight text-text-primary sm:text-2xl"
                  : "text-xl font-semibold tracking-tight text-text-primary"
              }
            >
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
            className={`shrink-0 rounded-full text-text-muted transition-colors hover:bg-surface-raisedHover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg disabled:cursor-not-allowed disabled:opacity-50 ${
              isResponsiveSheet
                ? "flex h-11 w-11 items-center justify-center bg-surface-subtle"
                : "p-2"
            }`}
            aria-label={t("common:a11y.closeDialog")}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div
          className={`custom-scrollbar min-h-0 flex-1 overflow-y-auto ${
            isResponsiveSheet
              ? "px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-5 sm:px-6 sm:pb-6"
              : "p-6"
          }`}
        >
          <div className="leading-relaxed text-text-secondary">{children}</div>
        </div>

        {footer ? (
          <div
            className={`flex justify-end gap-3 border-t ${
              isResponsiveSheet
                ? "border-border-subtle bg-surface-card px-5 py-4 sm:px-6"
                : "rounded-b-2xl border-border bg-surface-raised/80 p-5"
            }`}
          >
            {footer}
          </div>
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
      "bg-status-error-fg/10 text-status-error-fg enabled:hover:bg-status-error-fg/20 enabled:active:bg-status-error-fg/30 border border-status-error-fg/20",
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
  confirmVariant = "primary",
  confirmDisabled = false,
  cancelDisabled = confirmDisabled,
}: ConfirmDialogProps) => {
  const { t } = useI18n();

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={title}
      closeDisabled={cancelDisabled}
      footer={
        <>
          <DialogButton
            variant="ghost"
            onClick={onClose}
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
      }
    >
      {typeof message === "string" ? <p>{message}</p> : message}
    </Dialog>
  );
};
