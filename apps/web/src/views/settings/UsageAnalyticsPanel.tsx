import { useCallback, useSyncExternalStore } from "react";
import { BarChart2 } from "lucide-react";
import { useI18n } from "@lumoralingo/i18n/react";
import type { ConsentSnapshot } from "@lumoralingo/shared/telemetry";
import {
  getWebUsageAnalytics,
  type WebUsageAnalytics,
} from "../../telemetry/usageAnalytics";
import { SettingsRow, SettingsSection, Toggle } from "./SettingsControls";

const OFF: ConsentSnapshot = {
  decision: "unset",
  available: false,
  collecting: false,
  error: null,
};

export function UsageAnalyticsPanel({
  runtime,
}: {
  runtime?: WebUsageAnalytics | null;
}) {
  const owner = runtime === undefined ? getWebUsageAnalytics() : runtime;
  const { t } = useI18n();
  const subscribe = useCallback(
    (listener: () => void) => owner?.consent.subscribe(listener) ?? (() => {}),
    [owner],
  );
  const getSnapshot = useCallback(
    () => owner?.consent.snapshot() ?? OFF,
    [owner],
  );
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, () => OFF);
  const disclosure = owner?.getDisclosure();
  const available = snapshot.available && Boolean(disclosure);
  const showDetails =
    available || snapshot.decision !== "unset" || snapshot.error !== null;

  return (
    <SettingsSection
      compact
      title={t("settings:usageAnalytics.title")}
      icon={BarChart2}
    >
      <SettingsRow
        title={t("settings:usageAnalytics.label")}
        description={
          showDetails
            ? t("settings:usageAnalytics.description")
            : t("settings:usageAnalytics.unavailable")
        }
        layout="inline"
      >
        <Toggle
          ariaLabel={t("settings:usageAnalytics.label")}
          value={available && snapshot.decision === "granted"}
          disabled={!available}
          onChange={(enabled) => {
            if (available) void owner?.choose(enabled ? "granted" : "denied");
          }}
        />
      </SettingsRow>
      {available && disclosure ? (
        <div className="space-y-2 text-sm text-text-secondary">
          <p className="break-words">
            {t("settings:usageAnalytics.recipient", {
              recipient: disclosure.recipient,
              origin: disclosure.captureOrigin,
            })}
          </p>
          <a
            href={disclosure.privacyNotice}
            target="_blank"
            rel="noopener noreferrer"
            className="text-action-primary-bg underline underline-offset-4"
          >
            {t("settings:usageAnalytics.privacyNotice")}
          </a>
        </div>
      ) : showDetails ? (
        <p className="text-sm text-text-muted">
          {t("settings:usageAnalytics.unavailable")}
        </p>
      ) : null}
      {showDetails && (
        <p className="text-sm leading-relaxed text-text-muted">
          {t("settings:usageAnalytics.retention")}
        </p>
      )}
      {snapshot.error ? (
        <p role="alert" className="text-sm text-text-secondary">
          {t(
            snapshot.error === "storage"
              ? "settings:usageAnalytics.storageError"
              : "settings:usageAnalytics.sdkError",
          )}
        </p>
      ) : null}
    </SettingsSection>
  );
}
