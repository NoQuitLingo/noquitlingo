import { useEffect, useState, useSyncExternalStore } from "react";
import { useLocation } from "react-router-dom";
import { DEFAULT_UI_LOCALE } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import type { UpdateState } from "@lumoralingo/shared/updates";
import { webAudioOwnership } from "../../services/WebAudioOwnership";
import { webUsageActivity } from "../../telemetry/invitationActivity";
import { ReleaseHighlights } from "../ReleaseHighlights";
import { Dialog, DialogButton } from "../ui/Dialog";
import { useScopedToast } from "../ui/Toast";

function subscribeActivity(listener: () => void) {
  const offActivity = webUsageActivity.subscribe(listener);
  const offAudio = webAudioOwnership.subscribe(listener);
  return () => {
    offActivity();
    offAudio();
  };
}

function stoppingPoint() {
  // These are local surface/transport signals, independent of analytics consent.
  const activity = webUsageActivity.stoppingPoint();
  if (
    activity.learning ||
    activity.playing ||
    activity.audioBusy ||
    (!activity.audioRegistered &&
      webAudioOwnership.getSnapshot().ownerId !== null)
  )
    return "busy";
  if (!activity.visible) return "hidden";
  return activity.naturalStop ? "ready" : "idle";
}

export function LatestReleaseRequirement({ state }: { state: UpdateState }) {
  const { t } = useI18n();
  const { latestVersion, latestMinimumServerVersion, version } = state;
  if (
    !latestVersion ||
    !latestMinimumServerVersion ||
    latestVersion === version ||
    (!version && state.compatibility !== "server_too_old")
  )
    return null;
  return (
    <p className="text-sm text-text-secondary">
      {t("settings:about.releaseRequiresServer", {
        release: latestVersion,
        minimum: latestMinimumServerVersion,
      })}
    </p>
  );
}

type PromptProps = {
  state: UpdateState;
  version: string;
  manual: boolean;
  blocked: boolean;
  onClose(): void;
  onInstall(): void;
};

export function DesktopUpdatePrompt(props: PromptProps) {
  const { manual, blocked, version } = props;
  const { pathname } = useLocation();
  const { t } = useI18n();
  const activity = useSyncExternalStore(subscribeActivity, stoppingPoint);
  const busy = blocked || activity === "busy";
  const fromSettings =
    manual && (pathname === "/settings" || pathname === "/settings/about");
  const { showScopedToast, dismissScopedToast } = useScopedToast(version);
  useEffect(() => {
    if (busy && fromSettings)
      showScopedToast(t("settings:updates.busy"), "info");
    return dismissScopedToast;
  }, [busy, fromSettings, showScopedToast, dismissScopedToast, t]);

  if (busy || activity === "hidden" || (!fromSettings && activity !== "ready"))
    return null;
  return <UpdateDialog {...props} />;
}

function UpdateDialog({ state, version, onClose, onInstall }: PromptProps) {
  const { locale, t } = useI18n();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    // Don't steal focus from another dialog. Observe only while waiting for it.
    const reveal = () => {
      if (document.querySelector('dialog[open], [aria-modal="true"]')) return;
      observer.disconnect();
      setOpen(true);
    };
    const observer = new MutationObserver(reveal);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributeFilter: ["open", "aria-modal"],
    });
    reveal();
    return () => observer.disconnect();
  }, []);

  const progress =
    state.phase === "downloading" || state.phase === "installing";
  const reason =
    state.mandatory || state.compatibility === "client_too_old"
      ? t("settings:updates.clientTooOld")
      : state.compatibility === "unknown"
        ? t("settings:updates.unknown")
        : undefined;
  return (
    <Dialog
      isOpen={open}
      title={t(
        state.mandatory
          ? "settings:updates.required"
          : "settings:updates.available",
        { version },
      )}
      description={reason}
      maxWidth="max-w-lg"
      onClose={onClose}
      closeDisabled={progress}
      footer={
        progress ? (
          <p role="status" className="text-sm font-medium text-text-primary">
            {t(
              state.phase === "installing"
                ? "settings:updates.installing"
                : "settings:updates.downloading",
            )}
          </p>
        ) : (
          <>
            {!state.mandatory && (
              <DialogButton variant="secondary" onClick={onClose}>
                {t("settings:updates.later")}
              </DialogButton>
            )}
            <DialogButton onClick={onInstall}>
              {t("settings:updates.update")}
            </DialogButton>
          </>
        )
      }
    >
      <div className="space-y-5">
        {state.notes.map(({ version, highlights }) => {
          const lines = [locale, locale.split("-")[0], DEFAULT_UI_LOCALE, "en"]
            .map((language) => highlights[language])
            .find((entry) => entry?.length);
          return lines ? (
            <ReleaseHighlights
              key={version}
              version={version}
              highlights={lines}
            />
          ) : null;
        })}
        <LatestReleaseRequirement state={state} />
        <p className="text-sm">{t("settings:updates.restart")}</p>
      </div>
    </Dialog>
  );
}
