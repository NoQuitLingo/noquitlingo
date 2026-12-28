import { useContext } from "react";
import { CircleArrowUp } from "lucide-react";
import { useI18n } from "@noquitlingo/i18n/react";
import { LatestReleaseRequirement } from "../../components/desktop/DesktopUpdatePrompt";
import { Button, Select } from "../../components/ui";
import { DesktopUpdates, isUpdating } from "../../context/desktopUpdates";
import { SettingsRow, Toggle } from "./SettingsControls";

export function DesktopUpdateIndicator() {
  const { t } = useI18n();
  const updates = useContext(DesktopUpdates);
  const state = updates?.state;
  if (state?.phase !== "available" || !state.version) return null;
  return (
    <span className="ms-2 inline-flex align-middle text-action-primary-bg">
      <CircleArrowUp aria-hidden="true" className="size-4" />
      <span className="sr-only">
        {t(
          state.mandatory
            ? "settings:updates.required"
            : "settings:updates.available",
          { version: state.version },
        )}
      </span>
    </span>
  );
}

export function DesktopUpdateSettings() {
  const { t } = useI18n();
  const updates = useContext(DesktopUpdates);
  if (!updates) return null;
  const { state, run, review } = updates;
  const { phase, version, compatibility } = state;
  const busy = phase === "checking" || isUpdating(phase);
  const automatic = t("settings:updates.automatic");
  const channelTitle = t("settings:updates.channel");
  return (
    <section
      aria-label={t("settings:updates.title")}
      className="my-2 space-y-3"
    >
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          isLoading={busy}
          onClick={() => run({ type: "check" })}
        >
          {phase === "verifying" || phase === "restarting"
            ? t(`desktop:updater.${phase}`)
            : phase === "checking" ||
                phase === "downloading" ||
                phase === "installing"
              ? t(`settings:updates.${phase}`)
              : t("settings:updates.check")}
        </Button>
      </div>
      {phase === "available" && version && (
        <button
          type="button"
          className="flex items-center gap-2 rounded-md text-start text-sm font-semibold text-action-primary-bg hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          onClick={() => review(version)}
        >
          <CircleArrowUp aria-hidden="true" className="size-4 shrink-0" />
          {t(
            state.mandatory
              ? "settings:updates.required"
              : "settings:updates.available",
            { version },
          )}
        </button>
      )}
      {compatibility === "server_too_old" && (
        <p className="text-sm text-text-secondary">
          {t("settings:updates.serverTooOld")}
        </p>
      )}
      {compatibility === "client_too_old" && !version && (
        <div className="space-y-1 text-sm text-text-secondary">
          <p>{t("settings:updates.clientTooOld")}</p>
          {phase === "current" && <p>{t("settings:updates.noUpgrade")}</p>}
        </div>
      )}
      <LatestReleaseRequirement state={state} />
      <div>
        <SettingsRow title={automatic} layout="inline">
          <Toggle
            ariaLabel={automatic}
            value={state.automatic}
            disabled={busy}
            onChange={(enabled) => run({ type: "automatic", enabled })}
          />
        </SettingsRow>
        {state.channels.length > 1 && (
          <SettingsRow title={channelTitle}>
            <Select
              aria-label={channelTitle}
              className="w-full md:w-60"
              disabled={busy}
              value={state.channel}
              options={state.channels.map((channel) => ({
                value: channel,
                label: t(`settings:updates.${channel}`),
              }))}
              onChange={(event) => {
                const channel = state.channels.find(
                  (value) => value === event.target.value,
                );
                if (channel && channel !== state.channel)
                  run({ type: "channel", channel });
              }}
            />
          </SettingsRow>
        )}
      </div>
    </section>
  );
}
