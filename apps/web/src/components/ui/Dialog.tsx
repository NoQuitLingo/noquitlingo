import { useEffect, useRef } from "react";
import type { ReactNode, MouseEvent } from "react";
import { X } from "lucide-react";
import { createPortal } from "react-dom";

export const DIALOG_ROOT_Z_INDEX = 120;
const DIALOG_ROOT_Z_CLASS = "z-[120]";

interface DialogProps {
  isOpen: boolean;
  onClose: () => void;
  title?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  maxWidth?: string;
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

const FOCUSABLE_SELECTOR =
  'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

export const Dialog = ({
  isOpen,
  onClose,
  title,
  children,
  footer,
  maxWidth = "max-w-md",
}: DialogProps) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  // Prevent scrolling and manage focus
  useEffect(() => {
    if (isOpen) {
      previousFocusRef.current = document.activeElement as HTMLElement | null;
      document.body.style.overflow = "hidden";

      // Focus trap
      const focusableElements =
        dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);

      if (focusableElements && focusableElements.length > 0) {
        focusableElements[0].focus();
      }
    } else {
      document.body.style.overflow = "unset";
      if (previousFocusRef.current) {
        previousFocusRef.current.focus();
      }
    }

    return () => {
      document.body.style.overflow = "unset";
    };
  }, [isOpen]);

  // Close on escape key and handle Tab for focus trap
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isOpen) return;

      if (e.key === "Escape") {
        onClose();
      }

      if (e.key === "Tab") {
        const focusableElements =
          dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);

        if (!focusableElements || focusableElements.length === 0) return;

        const firstElement = focusableElements[0];
        const lastElement = focusableElements[focusableElements.length - 1];

        if (e.shiftKey) {
          if (document.activeElement === firstElement) {
            e.preventDefault();
            lastElement.focus();
          }
        } else {
          if (document.activeElement === lastElement) {
            e.preventDefault();
            firstElement.focus();
          }
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return createPortal(
    <div
      data-lumoralingo-dialog-root="true"
      className={`fixed inset-0 ${DIALOG_ROOT_Z_CLASS} flex items-center justify-center p-4`}
    >
      {/* Backdrop with blur */}
      <div
        className="absolute inset-0 bg-action-primary-bg/70 backdrop-blur-md transition-opacity"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Dialog Content */}
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="dialog-title"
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
            id="dialog-title"
            className="text-xl font-semibold text-text-primary tracking-tight"
          >
            {title}
          </h2>
          <button
            onClick={onClose}
            className="rounded-full p-2 text-text-muted transition-colors hover:bg-surface-raised hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg"
            aria-label="Close dialog"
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
    primary: "bg-action-primary-bg text-text-inverse hover:bg-action-primary-bg/90",
    danger:
      "bg-status-error-fg/10 text-status-error-fg hover:bg-status-error-fg/20 border border-status-error-fg/20",
    secondary:
      "border border-border-default bg-surface-raised text-text-primary hover:bg-surface-card",
    ghost:
      "bg-transparent text-text-muted hover:text-text-primary hover:bg-surface-raised",
  };

  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`
                inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium transition-colors
                disabled:opacity-50 disabled:cursor-not-allowed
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
  confirmText = "Confirm",
  cancelText = "Cancel",
  confirmVariant = "primary",
  confirmDisabled = false,
}: ConfirmDialogProps) => (
  <Dialog
    isOpen={isOpen}
    onClose={onClose}
    title={title}
    footer={
      <>
        <DialogButton variant="ghost" onClick={onClose}>
          {cancelText}
        </DialogButton>
        <DialogButton
          variant={confirmVariant}
          disabled={confirmDisabled}
          onClick={() => {
            void onConfirm();
          }}
        >
          {confirmText}
        </DialogButton>
      </>
    }
  >
    {typeof message === "string" ? <p>{message}</p> : message}
  </Dialog>
);
