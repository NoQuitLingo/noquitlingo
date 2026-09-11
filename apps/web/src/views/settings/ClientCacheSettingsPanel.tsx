import { useEffect, useRef, useState } from "react";
import { Database, Loader2 } from "lucide-react";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  CLIENT_CACHE_CATEGORY_MESSAGES,
  clientCacheClearMessage,
  useClientCacheSettings,
  type ClientCacheClearTarget,
  type ClientCacheSettingsOwners,
} from "@lumoralingo/shared";
import { ConfirmDialog, DialogButton } from "../../components/ui/Dialog";
import {
  getWebClientCache,
  getWebClientCacheDiagnostics,
  getWebMediaCache,
} from "../../lib/webClientCache";
import { SettingsSection } from "./SettingsControls";
import { LegacyDesktopAudioRecovery } from "./LegacyDesktopAudioRecovery";

export function ClientCacheSettingsPanel({
  owners,
}: {
  owners?: ClientCacheSettingsOwners;
}) {
  const { data, actions } = useClientCacheSettings(
    owners ?? {
      cache: getWebClientCache(),
      covers: getWebMediaCache(),
      diagnostics: getWebClientCacheDiagnostics(),
    },
  );
  const [confirmation, setConfirmation] =
    useState<ClientCacheClearTarget | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const resolveConfirmation = useRef<((value: boolean) => void) | null>(null);
  const settle = (value: boolean) => {
    resolveConfirmation.current?.(value);
    resolveConfirmation.current = null;
    setConfirmation(null);
  };
  useEffect(() => {
    if (data.busy === null) {
      resolveConfirmation.current?.(false);
      resolveConfirmation.current = null;
      setConfirmation(null);
    }
  }, [data.busy]);
  useEffect(() => () => resolveConfirmation.current?.(false), []);
  const clear = (target: ClientCacheClearTarget) => {
    void actions.clear(
      target,
      () =>
        new Promise<boolean>((resolve) => {
          resolveConfirmation.current = resolve;
          setConfirmation(target);
        }),
    );
  };
  return (
    <ClientCacheSettingsPanelView
      data={data}
      confirmation={confirmation}
      advanced={advanced}
      onRefresh={() => {
        void actions.refresh();
      }}
      onClear={clear}
      onToggleAdvanced={() => setAdvanced((current) => !current)}
      onCancelConfirmation={() => settle(false)}
      onConfirm={() => settle(true)}
    />
  );
}

export type ClientCacheSettingsViewData = ReturnType<
  typeof useClientCacheSettings
>["data"];

export function ClientCacheSettingsPanelView({
  data,
  confirmation,
  advanced,
  onRefresh,
  onClear,
  onToggleAdvanced,
  onCancelConfirmation,
  onConfirm,
}: {
  data: ClientCacheSettingsViewData;
  confirmation: ClientCacheClearTarget | null;
  advanced: boolean;
  onRefresh: () => void;
  onClear: (target: ClientCacheClearTarget) => void;
  onToggleAdvanced: () => void;
  onCancelConfirmation: () => void;
  onConfirm: () => void;
}) {
  const { t, formatter } = useI18n();
  const busy = data.busy !== null;
  const busyCategory = data.busy
    ? t(CLIENT_CACHE_CATEGORY_MESSAGES[data.busy])
    : null;
  const category = confirmation
    ? t(CLIENT_CACHE_CATEGORY_MESSAGES[confirmation])
    : "";
  return (
    <SettingsSection title={t("settings:clientCache.title")} icon={Database}>
      <p className="text-sm leading-relaxed text-text-muted">
        {t("settings:clientCache.description")}
      </p>
      <p className="text-xs leading-relaxed text-text-muted">
        {t("settings:clientCache.budgetDescription")}
      </p>
      <div className="flex flex-wrap gap-3">
        <DialogButton
          variant="secondary"
          disabled={busy || data.status === "loading"}
          onClick={onRefresh}
        >
          {data.status === "loading"
            ? t("common:status.loading")
            : t("common:actions.refresh")}
        </DialogButton>
        <DialogButton
          variant="secondary"
          disabled={busy || data.rows.length === 0}
          onClick={() => onClear("all")}
        >
          {t("settings:clientCache.clearAll")}
        </DialogButton>
      </div>
      <div
        role="status"
        aria-live="polite"
        className="text-sm text-text-secondary"
      >
        {busyCategory ? (
          <span className="flex items-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            {t("common:status.loading")} · {busyCategory}
          </span>
        ) : null}
        {data.feedback
          ? t(
              data.feedback === "cleared"
                ? "settings:clientCache.cleared"
                : "settings:clientCache.failure",
            )
          : null}
        {data.status === "unavailable" ? (
          <p>{t("settings:clientCache.unavailable")}</p>
        ) : null}
      </div>
      <ul className="divide-y divide-border-default">
        {data.rows.map((row) => {
          const label = t(CLIENT_CACHE_CATEGORY_MESSAGES[row.category]);
          return (
            <li
              key={row.category}
              className="flex flex-wrap items-center justify-between gap-3 py-3"
            >
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-medium text-text-primary">
                  {label}
                </h3>
                <p className="mt-1 text-xs text-text-muted">
                  {t("settings:clientCache.usage", {
                    used: row.usage
                      ? formatter.formatFileSize(row.usage.bytes)
                      : t("settings:clientCache.unknown"),
                    limit: formatter.formatFileSize(row.maxBytes),
                  })}
                </p>
              </div>
              <button
                type="button"
                className="rounded-lg border border-border-default px-3 py-2 text-sm text-text-primary disabled:opacity-50"
                disabled={busy}
                aria-label={t("settings:clientCache.clearTitle", {
                  category: label,
                })}
                onClick={() => onClear(row.category)}
              >
                {t("common:actions.clear")}
              </button>
            </li>
          );
        })}
      </ul>
      <details
        open={advanced}
        onToggle={(event) => {
          if (event.currentTarget.open !== advanced) onToggleAdvanced();
        }}
        className="text-xs leading-relaxed text-text-muted"
      >
        <summary className="cursor-pointer text-sm text-text-secondary">
          {t("settings:clientCache.advanced")}
        </summary>
        <p className="mt-2">
          {t("settings:clientCache.diagnosticsDescription")}
        </p>
        <p className="mt-2">
          {t("settings:clientCache.diagnostics", {
            hits: formatter.formatNumber(data.metrics.hits),
            misses: formatter.formatNumber(data.metrics.misses),
            refreshes: formatter.formatNumber(data.metrics.refreshes),
            failures: formatter.formatNumber(data.metrics.failures),
            duration: formatter.formatNumber(data.metrics.averageReadMs, {
              maximumFractionDigits: 1,
            }),
          })}
        </p>
      </details>
      <LegacyDesktopAudioRecovery />
      <ConfirmDialog
        isOpen={confirmation !== null}
        title={t("settings:clientCache.clearTitle", { category })}
        message={t(clientCacheClearMessage(confirmation ?? "all"), {
          category,
        })}
        confirmText={t("common:actions.clear")}
        onClose={onCancelConfirmation}
        onConfirm={onConfirm}
      />
    </SettingsSection>
  );
}
