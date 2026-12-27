import { useRef, useState } from "react";
import { useI18n } from "@noquitlingo/i18n/react";
import { useDeferDesktopUpdate } from "../../context/desktopUpdates";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@noquitlingo/i18n";
import {
  createDesktopLocalRecoveryArchive,
  restoreDesktopLocalRecoveryArchive,
} from "../../utils/desktopBridge";

export default function LocalRecoveryControls({
  disabled = false,
}: {
  disabled?: boolean;
}) {
  const { t, formatMessage } = useI18n();
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  useDeferDesktopUpdate(busy);
  const [message, setMessage] = useState<MessageDescriptor | null>(null);
  const perform = async (restore: boolean) => {
    if (disabled || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setMessage(null);
    try {
      const result = await (restore
        ? restoreDesktopLocalRecoveryArchive()
        : createDesktopLocalRecoveryArchive());
      if (result.status === "failed")
        setMessage(
          describeMessage(
            result.reason === "unavailable"
              ? "desktop:localRecovery.unavailable"
              : result.reason === "busy"
                ? "desktop:localRecovery.working"
                : "desktop:localRecovery.failed",
          ),
        );
      else if (result.status === "completed" && !restore)
        setMessage(describeMessage("desktop:localRecovery.created"));
    } catch {
      setMessage(describeMessage("desktop:localRecovery.failed"));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={disabled || busy}
          onClick={() => void perform(false)}
          className="rounded-lg border border-border bg-surface-card px-4 py-2 text-sm font-medium text-text-primary transition-colors hover:bg-surface-raisedHover disabled:cursor-not-allowed disabled:opacity-60"
        >
          {t("desktop:localRecovery.create")}
        </button>
        <button
          type="button"
          disabled={disabled || busy}
          onClick={() => void perform(true)}
          className="rounded-lg border border-border bg-surface-card px-4 py-2 text-sm font-medium text-text-primary transition-colors hover:bg-surface-raisedHover disabled:cursor-not-allowed disabled:opacity-60"
        >
          {t("desktop:localRecovery.restore")}
        </button>
      </div>
      {disabled || busy || message ? (
        <p
          role="status"
          aria-live="polite"
          className="text-sm text-text-secondary"
        >
          {disabled
            ? t("desktop:localRecovery.unavailable")
            : busy
              ? t("desktop:localRecovery.working")
              : message
                ? formatMessage(message)
                : null}
        </p>
      ) : null}
    </div>
  );
}
