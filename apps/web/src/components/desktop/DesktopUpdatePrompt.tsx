import {
  useEffect,
  useId,
  useState,
  useSyncExternalStore,
  type Ref,
} from "react";
import { DEFAULT_UI_LOCALE } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import type { UpdateState } from "@noquitlingo/shared/updates";
import {
  isUpdating,
  serverRequirement,
  updateProgressLabels,
} from "../../context/desktopUpdates";
import { webAudioOwnership } from "../../services/WebAudioOwnership";
import { webUsageActivity } from "../../telemetry/invitationActivity";
import { Button } from "../ui";
import { CornerNotice, useScopedToast } from "../ui/Toast";
import "./desktopUpdateNotes.css";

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

function LatestReleaseRequirement({ state }: { state: UpdateState }) {
  const { formatMessage } = useI18n();
  const { latestVersion, latestMinimumServerVersion, version } = state;
  // An older compatible offer can coexist with a newer, blocked release.
  if (
    state.compatibility !== "server_too_old" &&
    (!version ||
      !latestVersion ||
      !latestMinimumServerVersion ||
      latestVersion === version)
  )
    return null;
  return (
    <p role="status" className="text-sm text-text-secondary">
      {formatMessage(serverRequirement(state))}
    </p>
  );
}

type PromptProps = {
  noticeRef: Ref<HTMLElement>;
  state: UpdateState;
  version: string;
  intent: "automatic" | "check" | "review";
  blocked: boolean;
  onClose(): void;
  onInstall(): void;
};

export function DesktopUpdatePrompt({
  noticeRef,
  state,
  version,
  intent,
  blocked,
  onClose,
  onInstall,
}: PromptProps) {
  const { locale, t } = useI18n();
  const titleId = useId();
  const notesId = useId();
  const manual = intent !== "automatic";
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
  return (
    <CornerNotice>
      <section
        ref={noticeRef}
        tabIndex={-1}
        aria-labelledby={titleId}
        className="pointer-events-auto flex max-h-[min(calc(200dvh/3),32rem)] w-fit max-w-[min(24rem,100%)] flex-col gap-3 overflow-y-auto overscroll-contain rounded-2xl border border-border-default bg-surface-raised p-5 text-start text-sm text-text-primary shadow-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
      >
        <div role="status" aria-atomic="true" className="space-y-1">
          <h3 id={titleId} className="text-base font-semibold">
            {progress
              ? t("settings:screen.version", { version })
              : t(
                  state.mandatory
                    ? "settings:updates.required"
                    : "desktop:updater.releaseAvailableMessage",
                  { version },
                )}
          </h3>
          {progress ? (
            // One grid cell reserves the widest and tallest translated phase.
            <p className="grid text-text-secondary [overflow-wrap:anywhere]">
              {Object.entries(updateProgressLabels).map(([phase, key]) => (
                <span
                  key={phase}
                  aria-hidden={phase !== state.phase}
                  className="col-start-1 row-start-1 aria-hidden:invisible"
                >
                  {t(key)}
                </span>
              ))}
            </p>
          ) : (
            <p className="text-text-secondary">
              {t("settings:updates.restart")}
            </p>
          )}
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
              <details
                open={intent === "review"}
                className="desktop-update-notes flex flex-col open:min-h-12"
              >
                <summary
                  id={notesId}
                  className="shrink-0 cursor-pointer font-medium"
                >
                  {t("settings:about.whatsNew")}
                </summary>
                <ul
                  aria-labelledby={notesId}
                  className="-me-3 mt-2 min-h-0 list-disc space-y-1 overflow-y-auto overscroll-contain pe-2 text-text-secondary [overflow-wrap:anywhere] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                >
                  {lines.map((line, index) => (
                    <li key={index} dir="auto" className="ms-5">
                      {line}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            <div className="flex shrink-0 flex-wrap items-center gap-2">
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
