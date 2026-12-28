import { useEffect, useState, useSyncExternalStore } from "react";
import { DEFAULT_UI_LOCALE } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import type { UpdateState } from "@noquitlingo/shared/updates";
import { isUpdating } from "../../context/desktopUpdates";
import { webAudioOwnership } from "../../services/WebAudioOwnership";
import { webUsageActivity } from "../../telemetry/invitationActivity";
import { Button } from "../ui";
import { CornerNotice, useScopedToast } from "../ui/Toast";

function subscribeActivity(listener: () => void) {
  const offActivity = webUsageActivity.subscribe(listener);
  const offAudio = webAudioOwnership.subscribe(listener);
  return () => {
    offActivity();
    offAudio();
  };
}

function stoppingPoint() {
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

export function DesktopUpdatePrompt({
  state,
  version,
  manual,
  blocked,
  onClose,
  onInstall,
}: PromptProps) {
  const { locale, t } = useI18n();
  const activity = useSyncExternalStore(subscribeActivity, stoppingPoint);
  const busy = blocked || activity === "busy";
  const progress = isUpdating(state.phase);
  const eligible =
    activity !== "hidden" &&
    (progress || (!busy && (manual || activity === "ready")));
  const { showScopedToast, dismissScopedToast } = useScopedToast(version);
  const [covered, setCovered] = useState(true);
  useEffect(() => {
    // Don't observe the whole learning surface while a notice is deferred.
    if (!eligible) return;
    const sync = () =>
      setCovered(!!document.querySelector('dialog[open], [aria-modal="true"]'));
    const observer = new MutationObserver(sync);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["open", "aria-modal"],
    });
    sync();
    return () => observer.disconnect();
  }, [eligible]);
  useEffect(() => {
    if (busy && manual && !progress)
      showScopedToast(t("settings:updates.busy"), "info");
    return dismissScopedToast;
  }, [busy, manual, progress, showScopedToast, dismissScopedToast, t]);

  if (!eligible || covered) return null;

  const highlights = state.notes.find(
    (note) => note.version === version,
  )?.highlights;
  const lines = [locale, locale.split("-")[0], DEFAULT_UI_LOCALE, "en"]
    .map((language) => highlights?.[language])
    .find((entry) => entry?.length);
  const phase = state.phase;
  const status =
    phase === "verifying" || phase === "restarting"
      ? t(`desktop:updater.${phase}`)
      : phase === "downloading" || phase === "installing"
        ? t(`settings:updates.${phase}`)
        : null;
  return (
    <CornerNotice>
      <section
        aria-label={t("settings:updates.title")}
        className="pointer-events-auto max-h-[min(65dvh,32rem)] w-[min(24rem,100%)] space-y-3 overflow-y-auto rounded-2xl border border-border-default bg-surface-raised p-5 text-start text-sm text-text-primary shadow-soft"
      >
        <div role="status" aria-atomic="true" className="space-y-1">
          <h3 className="text-base font-semibold">
            {progress
              ? t("settings:screen.version", { version })
              : t(
                  state.mandatory
                    ? "settings:updates.required"
                    : "desktop:updater.releaseAvailableMessage",
                  { version },
                )}
          </h3>
          <p className="text-text-secondary">
            {status ?? t("settings:updates.restart")}
          </p>
        </div>
        {!progress && (
          <>
            {state.mandatory || state.compatibility === "client_too_old" ? (
              <p>{t("settings:updates.clientTooOld")}</p>
            ) : state.compatibility === "unknown" ? (
              <p>{t("settings:updates.unknown")}</p>
            ) : null}
            <LatestReleaseRequirement state={state} />
            {lines && (
              <details>
                <summary className="cursor-pointer font-medium">
                  {t("settings:about.whatsNew")}
                </summary>
                <ul className="mt-2 list-disc space-y-1 ps-5 text-text-secondary [overflow-wrap:anywhere]">
                  {lines.map((line, index) => (
                    <li key={index} dir="auto">
                      {line}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" onClick={onInstall}>
                {t("desktop:updater.actions.updateNow")}
              </Button>
              {!state.mandatory && (
                <Button type="button" variant="ghost" onClick={onClose}>
                  {t("settings:updates.later")}
                </Button>
              )}
            </div>
          </>
        )}
      </section>
    </CornerNotice>
  );
}
