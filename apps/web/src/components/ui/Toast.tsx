/* eslint-disable react-refresh/only-export-components */
import React, {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@noquitlingo/i18n/react";
import { ChevronRight, X } from "lucide-react";
import { RetryIconButton } from "./RetryIconButton";

type ToastType = "success" | "error" | "warning" | "info";

export interface ToastAction {
  label: string;
  onClick: () => void;
  autoDismiss?: boolean;
  kind?: "retry";
  disabled?: boolean;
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
const NoticeHost = React.createContext<HTMLDivElement | null>(null);

// Stateful notices share the normal stack, player clearance and RTL placement.
export function CornerNotice({ children }: { children: ReactNode }) {
  const host = React.useContext(NoticeHost);
  return host ? createPortal(children, host) : null;
}
let nextToastId = 1;

export const ToastProvider = ({ children }: ToastProviderProps) => {
  const { t } = useI18n();
  const [toasts, setToasts] = useState<ToastData[]>([]);
  const [noticeHost, setNoticeHost] = useState<HTMLDivElement | null>(null);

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
      <NoticeHost.Provider value={noticeHost}>{children}</NoticeHost.Provider>
      <div
        role="region"
        aria-label={t("common:a11y.notifications")}
        className="pointer-events-none fixed inset-x-4 top-[calc(env(safe-area-inset-top,0px)+4.5rem)] z-[100] flex flex-col items-center gap-2 lg:contents"
      >
        {(["top", "bottom"] as const).map((placement) => {
          const placedToasts = toasts.filter(
            (toast) => toast.placement === placement,
          );
          if (placement === "top" && placedToasts.length === 0) return null;

          return (
            <div
              key={placement}
              ref={placement === "bottom" ? setNoticeHost : undefined}
              data-toast-placement={placement}
              className={`flex w-full flex-col items-center gap-2 lg:fixed lg:end-6 lg:z-[100] lg:w-auto lg:max-w-[calc(100vw-3rem)] lg:items-end ${placement === "top" ? "lg:top-[calc(1.5rem+env(safe-area-inset-top,0px)+var(--noquitlingo-titlebar-height,0px))]" : "lg:bottom-[calc(1.5rem+max(var(--app-player-notice-clearance,0px),var(--app-reader-notice-clearance,0px))+var(--app-upload-notice-clearance,0px))]"}`}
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

// A contextual operation owns one notice at a time. Its retry must not
// outlive the route, document, or operation that created it.
export function useScopedToast(scopeKey: string) {
  const toast = useOptionalToast();
  const noticeId = useRef<number | null>(null);
  const dismissScopedToast = useCallback(() => {
    if (noticeId.current !== null) toast?.dismissToast(noticeId.current);
    noticeId.current = null;
  }, [toast]);
  useLayoutEffect(() => dismissScopedToast, [dismissScopedToast, scopeKey]);

  const showScopedToast = useCallback(
    (...args: Parameters<ToastContextValue["addToast"]>) => {
      dismissScopedToast();
      noticeId.current = toast?.addToast(...args) ?? null;
    },
    [dismissScopedToast, toast],
  );

  return { showScopedToast, dismissScopedToast };
}

// A modal can own a notice without putting its retry outside the focus trap.
export function ToastNotice({
  message,
  type,
  action,
  onDismiss,
}: Pick<ToastData, "message" | "type" | "action"> & { onDismiss: () => void }) {
  return (
    <ToastItem
      id={0}
      message={message}
      type={type}
      duration={DEFAULT_DURATION[type]}
      action={action}
      placement="bottom"
      onDismiss={onDismiss}
    />
  );
}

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
  const dismissTimer = useRef<number | undefined>(undefined);
  const [paused, setPaused] = useState(false);

  const dismiss = useCallback(() => {
    if (dismissedRef.current) return;
    dismissedRef.current = true;
    setIsVisible(false);
    dismissTimer.current = window.setTimeout(() => onDismiss(id), 300);
  }, [id, onDismiss]);
  useEffect(() => () => window.clearTimeout(dismissTimer.current), []);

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

  const role = type === "error" || type === "warning" ? "alert" : "status";
  const activate = () => {
    if (dismissedRef.current || action?.disabled) return;
    dismiss();
    action?.onClick();
  };
  const messageClass =
    "min-w-0 whitespace-pre-line text-sm leading-[22px] text-text-primary [overflow-wrap:anywhere] [text-wrap:pretty]";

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
        pointer-events-auto flex w-fit max-w-[min(390px,100%)] items-center lg:max-w-[min(36rem,calc(100vw-3rem))]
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
      {action?.kind === "retry" ? (
        <>
          <span
            id={messageId}
            className={`${messageClass} flex-1 py-3 ps-[18px] pe-2`}
          >
            {message}
          </span>
          <RetryIconButton
            label={action.label}
            describedBy={messageId}
            disabled={action.disabled}
            onClick={activate}
          />
        </>
      ) : (
        <button
          type="button"
          aria-label={action?.label ?? t("common:a11y.dismissNotification")}
          aria-describedby={messageId}
          disabled={action?.disabled}
          onClick={activate}
          className={`flex min-w-0 flex-1 items-center gap-2.5 rounded-3xl px-[18px] py-3 text-start outline-none focus-visible:ring-2 focus-visible:ring-status-info-fg ${action ? "pe-1" : ""}`}
        >
          <span id={messageId} className={messageClass}>
            {message}
          </span>
          {action ? (
            <ChevronRight
              className="h-4 w-4 flex-none text-text-muted rtl:rotate-180"
              aria-hidden="true"
            />
          ) : null}
        </button>
      )}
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
