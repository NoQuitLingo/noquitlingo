import { useCallback, useId } from "react";
import type { ReactNode, MouseEvent } from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import { X } from "lucide-react";
import { createPortal } from "react-dom";
import { useModalFocus } from "../../hooks/useModalFocus";

export const DIALOG_ROOT_Z_INDEX = 120;
const DIALOG_ROOT_Z_CLASS = "z-[120]";

interface DialogProps {
  isOpen: boolean;
  onClose: () => void;
  title?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  maxWidth?: string;
  closeDisabled?: boolean;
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
}

export const Dialog = ({
  isOpen,
  onClose,
  title,
  children,
  footer,
  maxWidth = "max-w-md",
  closeDisabled = false,
}: DialogProps) => {
  const { t } = useI18n();
  const titleId = useId();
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
      data-lumoralingo-dialog-root="true"
      className={`fixed inset-0 ${DIALOG_ROOT_Z_CLASS} flex items-center justify-center p-4`}
    >
      {/* Backdrop with blur */}
      <div
        className="absolute inset-0 bg-action-primary-bg/70 backdrop-blur-md transition-opacity"
        onClick={handleClose}
        aria-hidden="true"
      />

      {/* Dialog Content */}
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title ? undefined : t("common:a11y.dialog")}
        aria-labelledby={title ? titleId : undefined}
        tabIndex={-1}
        className={`
                    relative w-full ${maxWidth}
                    bg-surface-card border border-border rounded-2xl
                    shadow-2xl shadow-text-primary/20
                    flex flex-col max-h-[90vh]
                    opacity-100 scale-100 animate-in fade-in zoom-in-95 duration-200
                `}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border p-5">
          <h2
            id={titleId}
            className="text-xl font-semibold text-text-primary tracking-tight"
          >
            {title}
          </h2>
          <button
            type="button"
            onClick={handleClose}
            disabled={closeDisabled}
            className="rounded-full p-2 text-text-muted transition-colors hover:bg-surface-raisedHover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg disabled:cursor-not-allowed disabled:opacity-50"
            aria-label={t("common:a11y.closeDialog")}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto custom-scrollbar">
          <div className="text-text-secondary leading-relaxed">{children}</div>
        </div>

        {/* Footer */}
        {footer && (
          <div className="flex justify-end gap-3 rounded-b-2xl border-t border-border bg-surface-raised/80 p-5">
            {footer}
          </div>
        )}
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
}: ConfirmDialogProps) => {
  const { t } = useI18n();

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={title}
      closeDisabled={confirmDisabled}
      footer={
        <>
          <DialogButton
            variant="ghost"
            onClick={onClose}
            disabled={confirmDisabled}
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
