/* eslint-disable react-refresh/only-export-components */
import React, {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import { X, Check, AlertTriangle, ChevronRight, Info } from "lucide-react";

type ToastType = "success" | "error" | "warning" | "info";

export interface ToastAction {
  label: string;
  onClick: () => void;
  autoDismiss?: boolean;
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
  ) => number;
  dismissToast: (id: number) => void;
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
      return id;
    },
    [],
  );

  const dismissToast = useCallback((id: number) => {
    setToasts((previous) => previous.filter((toast) => toast.id !== id));
  }, []);

  const contextValue = useMemo(
    () => ({ addToast, dismissToast }),
    [addToast, dismissToast],
  );

  return (
    <ToastContext.Provider value={contextValue}>
      {children}
      <div
        role="region"
        aria-label={t("common:a11y.notifications")}
        className="pointer-events-none fixed inset-x-4 top-[calc(env(safe-area-inset-top,0px)+4.5rem)] z-[100] flex flex-col items-center gap-2 lg:contents"
      >
        {(["top", "bottom"] as const).map((placement) => {
          const placedToasts = toasts.filter(
            (toast) => toast.placement === placement,
          );
          if (placedToasts.length === 0) return null;

          return (
            <div
              key={placement}
              data-toast-placement={placement}
              className={`flex w-full flex-col items-center gap-2 lg:fixed lg:end-6 lg:z-[100] lg:w-auto lg:max-w-[calc(100vw-3rem)] lg:items-end ${placement === "top" ? "lg:top-[calc(1.5rem+env(safe-area-inset-top,0px)+var(--lumoralingo-titlebar-height,0px))]" : "lg:bottom-[calc(1.5rem+var(--app-player-notice-clearance,0px))]"}`}
            >
              {placedToasts.map((toast) => (
                <ToastItem key={toast.id} {...toast} onDismiss={dismissToast} />
              ))}
            </div>
          );
        })}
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
  placement,
  onDismiss,
}: ToastItemProps) => {
  const { t } = useI18n();
  const messageId = useId();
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
      !paused && (!action || action.autoDismiss)
        ? window.setTimeout(dismiss, duration)
        : undefined;
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [action, dismiss, duration, paused]);

  const variants = {
    success: { text: "text-status-success-fg", icon: Check },
    error: { text: "text-status-error-fg", icon: AlertTriangle },
    warning: { text: "text-status-warning-fg", icon: AlertTriangle },
    info: { text: "text-status-info-fg", icon: Info },
  };

  const style = variants[type] || variants.info;
  const Icon = style.icon;
  const role = type === "error" || type === "warning" ? "alert" : "status";

  return (
    <div
      role={role}
      aria-atomic="true"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget))
          setPaused(false);
      }}
      className={`
        pointer-events-auto flex w-fit max-w-[min(390px,100%)] items-center
        rounded-3xl border border-border-default bg-surface-raised shadow-soft
        transition-[opacity,transform] duration-300 ease-out motion-reduce:transition-none
        ${
          isVisible
            ? "translate-y-0 opacity-100"
            : placement === "top"
              ? "-translate-y-1 opacity-0"
              : "-translate-y-1 opacity-0 lg:translate-y-1"
        }
      `}
    >
      <button
        type="button"
        aria-label={action?.label ?? t("common:a11y.dismissNotification")}
        aria-describedby={messageId}
        onClick={() => {
          action?.onClick();
          dismiss();
        }}
        className={`flex min-w-0 flex-1 items-start gap-2.5 rounded-3xl px-[18px] py-3 text-start outline-none focus-visible:ring-2 focus-visible:ring-status-info-fg ${action ? "pe-1" : ""}`}
      >
        <Icon
          className={`mt-0.5 h-[18px] w-[18px] flex-none ${style.text}`}
          strokeWidth={1.8}
          aria-hidden="true"
        />
        <span
          id={messageId}
          className="min-w-0 whitespace-pre-line text-sm leading-[22px] text-text-primary [overflow-wrap:anywhere]"
        >
          {message}
        </span>
        {action ? (
          <ChevronRight
            className="mt-1 h-4 w-4 flex-none text-text-muted rtl:rotate-180"
            aria-hidden="true"
          />
        ) : null}
      </button>
      {action ? (
        <button
          type="button"
          onClick={dismiss}
          className="me-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-surface-raisedHover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-status-info-fg"
          aria-label={t("common:a11y.dismissNotification")}
        >
          <X size={14} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
};
