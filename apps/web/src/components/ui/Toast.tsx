/* eslint-disable react-refresh/only-export-components */
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import { X, CheckCircle, AlertTriangle, Info } from "lucide-react";

type ToastType = "success" | "error" | "warning" | "info";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

interface ToastData {
  id: number;
  message: string;
  type: ToastType;
  duration: number;
  action?: ToastAction;
  placement: "top" | "bottom";
}

interface ToastContextValue {
  addToast: (
    message: string,
    type?: ToastType,
    duration?: number,
    action?: ToastAction,
    placement?: "top" | "bottom",
  ) => void;
}

interface ToastProviderProps {
  children: ReactNode;
}

interface ToastItemProps extends ToastData {
  onDismiss: (id: number) => void;
}

const DEFAULT_DURATION: Record<ToastType, number> = {
  success: 3500,
  info: 4000,
  warning: 6000,
  error: 8000,
};

const ToastContext = React.createContext<ToastContextValue | null>(null);
let nextToastId = 1;

export const ToastProvider = ({ children }: ToastProviderProps) => {
  const { t } = useI18n();
  const [toasts, setToasts] = useState<ToastData[]>([]);

  const addToast = useCallback(
    (
      message: string,
      type: ToastType = "info",
      duration = DEFAULT_DURATION[type],
      action?: ToastAction,
      placement: "top" | "bottom" = "bottom",
    ) => {
      const id = nextToastId++;
      setToasts((previous) =>
        type === "info" &&
        previous.some(
          (toast) => toast.type === type && toast.message === message,
        )
          ? previous
          : [...previous, { id, message, type, duration, action, placement }],
      );
    },
    [],
  );

  const removeToast = useCallback((id: number) => {
    setToasts((previous) => previous.filter((toast) => toast.id !== id));
  }, []);

  const contextValue = useMemo(() => ({ addToast }), [addToast]);

  return (
    <ToastContext.Provider value={contextValue}>
      {children}
      <div role="region" aria-label={t("common:a11y.notifications")}>
        {(["top", "bottom"] as const).map((placement) => (
          <div
            key={placement}
            data-toast-placement={placement}
            className={`pointer-events-none fixed end-4 start-4 z-50 flex flex-col items-end gap-2 sm:start-auto ${placement === "top" ? "top-[calc(1rem+env(safe-area-inset-top,0px)+var(--lumoralingo-titlebar-height,0px))]" : "bottom-[calc(1rem+env(safe-area-inset-bottom,0px)+var(--app-mobile-bottom-nav-height,0px)+var(--app-player-notice-clearance,0px))] lg:bottom-[calc(1rem+var(--app-player-notice-clearance,0px))]"}`}
          >
            {toasts
              .filter((toast) => toast.placement === placement)
              .map((toast) => (
                <ToastItem key={toast.id} {...toast} onDismiss={removeToast} />
              ))}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
};

export const useOptionalToast = () => React.useContext(ToastContext);

export const useToast = () => {
  const context = useOptionalToast();
  if (!context) {
    throw new Error("useToast must be used within a ToastProvider");
  }
  return context;
};

const ToastItem = ({
  id,
  message,
  type,
  duration,
  action,
  onDismiss,
}: ToastItemProps) => {
  const { t } = useI18n();
  const [isVisible, setIsVisible] = useState(false);
  const dismissedRef = useRef(false);
  const [paused, setPaused] = useState(false);

  const dismiss = useCallback(() => {
    if (dismissedRef.current) return;
    dismissedRef.current = true;
    setIsVisible(false);
    window.setTimeout(() => onDismiss(id), 300);
  }, [id, onDismiss]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => setIsVisible(true));
    const timer =
      !paused && !action ? window.setTimeout(dismiss, duration) : undefined;
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [action, dismiss, duration, paused]);

  const variants = {
    success: {
      bg: "bg-surface-raised",
      border: "border-status-success-fg",
      text: "text-status-success-fg",
      icon: CheckCircle,
    },
    error: {
      bg: "bg-surface-raised",
      border: "border-status-error-fg",
      text: "text-status-error-fg",
      icon: AlertTriangle,
    },
    warning: {
      bg: "bg-surface-raised",
      border: "border-status-warning-fg",
      text: "text-status-warning-fg",
      icon: AlertTriangle,
    },
    info: {
      bg: "bg-surface-raised",
      border: "border-status-info-fg",
      text: "text-status-info-fg",
      icon: Info,
    },
  };

  const style = variants[type] || variants.info;
  const Icon = style.icon;
  const role = type === "error" || type === "warning" ? "alert" : "status";

  return (
    <div
      role={role}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget))
          setPaused(false);
      }}
      className={`
        pointer-events-auto flex w-full max-w-sm items-start gap-3 sm:min-w-[300px]
        border p-4 shadow-hard ${style.border} ${style.bg}
        transition-all duration-300 ease-out
        ${
          isVisible
            ? "translate-x-0 opacity-100"
            : "opacity-0 ltr:translate-x-full rtl:-translate-x-full"
        }
      `}
    >
      <Icon className={`h-5 w-5 flex-none ${style.text}`} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="text-sm leading-relaxed text-text-primary">{message}</p>
        {action ? (
          <button
            type="button"
            onClick={() => {
              action.onClick();
              dismiss();
            }}
            className="mt-2 text-sm font-semibold text-action-primary-bg underline-offset-2 hover:underline"
          >
            {action.label}
          </button>
        ) : null}
      </div>
      <button
        type="button"
        onClick={dismiss}
        className="text-text-muted transition-colors hover:text-text-primary"
        aria-label={t("common:a11y.dismissNotification")}
      >
        <X size={14} />
      </button>
    </div>
  );
};
