import { useContext, useLayoutEffect, useRef, type ContextType } from "react";
import { Copy } from "lucide-react";
import { useI18n } from "@noquitlingo/i18n/react";
import { Button, Select } from "../../components/ui";
import {
  DesktopUpdates,
  isUpdating,
  updateProgressLabels,
} from "../../context/desktopUpdates";
import { SettingsRow, Toggle } from "./SettingsControls";

export function DesktopUpdateIndicator() {
  const { t } = useI18n();
  const updates = useContext(DesktopUpdates);
  if (!updates || updates.notice) return null;
  const { state } = updates;
  if (state.phase !== "available" || !state.version) return null;
  return (
    <span className="size-1.5 shrink-0 rounded-full bg-action-primary-bg">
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

export function DesktopUpdateSettings({
  updates,
  installedVersion,
  onCopyVersion,
}: {
  updates: NonNullable<ContextType<typeof DesktopUpdates>>;
  installedVersion: string | null;
  onCopyVersion: () => void;
}) {
  const { t } = useI18n();
  const { state, notice, run, review } = updates;
  const { phase, version, compatibility } = state;
  const available = phase === "available" ? version : null;
  const busy = phase === "checking" || isUpdating(phase);
  // A keyboard request hands focus to the notice, never to Update now.
  // Automatic offers must not interrupt someone using another control.
  const keyboardTrigger = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    const trigger = keyboardTrigger.current;
    if (!trigger || busy) return;
    const active = document.activeElement;
    if (active === document.body || active === trigger) {
      (notice ?? trigger).focus({ preventScroll: true });
      if (notice || (available && state.prompt)) return;
    }
    keyboardTrigger.current = null;
  }, [available, busy, notice, state.prompt]);

  const copyLabel = t("settings:about.copyVersion");
  const checkLabel = isUpdating(phase)
    ? t(updateProgressLabels[phase])
    : t(
        phase === "checking"
          ? "settings:updates.checking"
          : "settings:updates.check",
      );
  const automatic = t("settings:updates.automatic");
  const channelTitle = t("settings:updates.channel");
  return (
    <section
      aria-label={t("settings:updates.title")}
      className="mb-2 space-y-4"
    >
      <div className="flex min-h-12 flex-wrap items-center gap-x-4 gap-y-2">
        {installedVersion && (
          <div className="flex min-w-0 items-center gap-1">
            <p className="min-w-0 break-words text-base font-medium text-text-primary md:font-serif md:tracking-wide">
              {installedVersion}
            </p>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              icon={Copy}
              className="!text-text-muted hover:!text-text-primary"
              title={copyLabel}
              onClick={onCopyVersion}
            >
              <span className="sr-only">{copyLabel}</span>
            </Button>
          </div>
        )}
        <Button
          type="button"
          variant="outline"
          className={`ms-auto !h-auto min-h-9 max-w-full ${notice ? "invisible" : ""}`}
          isLoading={busy}
          onClick={(event) => {
            keyboardTrigger.current =
              event.detail === 0 ? event.currentTarget : null;
            if (available) review(available);
            else run({ type: "check" });
          }}
        >
          <span className="min-w-0 whitespace-normal break-words">
            {available
              ? t("desktop:updater.actions.viewUpdate", { version: available })
              : checkLabel}
          </span>
        </Button>
      </div>
      {available && state.mandatory && !notice && (
        <p className="text-sm text-text-secondary">
          {t("settings:updates.required", { version: available })}
        </p>
      )}
      {compatibility === "client_too_old" && !version && (
        <div className="space-y-1 text-sm text-text-secondary">
          <p>{t("settings:updates.clientTooOld")}</p>
          {phase === "current" && <p>{t("settings:updates.noUpgrade")}</p>}
        </div>
      )}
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
