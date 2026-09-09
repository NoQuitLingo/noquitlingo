import { useEffect, useRef, useState } from "react";
import { authService } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import { ConfirmDialog, DialogButton } from "../../components/ui/Dialog";
import { getWebClientCache } from "../../lib/webClientCache";
import { isDesktopRuntime } from "../../utils/desktopBridge";
import { prepareLegacyDesktopAudioRecovery } from "../../utils/podcastOfflineStorage";

/** Separate from disposable cache clearing: legacy bytes are never claimed
 * automatically and recovery only creates current-account download links. */
export function LegacyDesktopAudioRecovery() {
  const { t, formatter } = useI18n();
  const prepared = useRef<(() => Promise<number[]>) | null>(null);
  const lifetime = useRef({ epoch: 0 }).current;
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<number | "failed" | null>(null);
  useEffect(() => {
    if (!isDesktopRuntime()) return;
    const unsubscribe = getWebClientCache().subscribe((change) => {
      if (change.kind !== "scope") return;
      lifetime.epoch++;
      prepared.current = null;
      setConfirming(false);
      setBusy(false);
      setResult(null);
    });
    return () => {
      lifetime.epoch++;
      prepared.current = null;
      unsubscribe();
    };
  }, [lifetime]);
  if (!isDesktopRuntime()) return null;
  const recover = async () => {
    const execute = prepared.current;
    prepared.current = null;
    setConfirming(false);
    if (!execute) return;
    const generation = lifetime.epoch;
    const guard = authService.captureRuntimeGuard();
    const current = () => lifetime.epoch === generation && guard();
    setBusy(true);
    setResult(null);
    try {
      const restored = await execute();
      if (current()) setResult(restored.length);
    } catch {
      if (current()) setResult("failed");
    } finally {
      if (current()) setBusy(false);
    }
  };
  return (
    <div className="space-y-3 border-t border-border-default pt-5">
      <h3 className="text-base font-medium text-text-primary">
        {t("settings:legacyAudioRecovery.title")}
      </h3>
      <p className="text-sm leading-relaxed text-text-muted">
        {t("settings:legacyAudioRecovery.description")}
      </p>
      <DialogButton
        variant="secondary"
        disabled={busy}
        onClick={() => {
          prepared.current = prepareLegacyDesktopAudioRecovery();
          setResult(null);
          if (!prepared.current) {
            setResult("failed");
            return;
          }
          setConfirming(true);
        }}
      >
        {busy
          ? t("common:status.loading")
          : t("settings:legacyAudioRecovery.action")}
      </DialogButton>
      {result !== null ? (
        <p role="status" className="text-sm text-text-secondary">
          {result === "failed"
            ? t("settings:legacyAudioRecovery.failure")
            : result === 0
              ? t("settings:legacyAudioRecovery.noMatches")
              : t("settings:legacyAudioRecovery.success", {
                  total: formatter.formatNumber(result),
                })}
        </p>
      ) : null}
      <ConfirmDialog
        isOpen={confirming}
        title={t("settings:legacyAudioRecovery.confirmTitle")}
        message={t("settings:legacyAudioRecovery.confirm")}
        confirmText={t("settings:legacyAudioRecovery.action")}
        onClose={() => {
          prepared.current = null;
          setConfirming(false);
        }}
        onConfirm={recover}
      />
    </div>
  );
}
