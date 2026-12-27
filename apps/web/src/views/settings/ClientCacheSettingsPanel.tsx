import { useEffect, useRef, useState } from "react";
import { Database, Loader2 } from "lucide-react";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  CLIENT_CACHE_CATEGORY_MESSAGES,
  clientCacheClearMessage,
  useClientCacheSettings,
  type ClientCacheClearTarget,
  type ClientCacheSettingsOwners,
} from "@noquitlingo/shared";
import { ConfirmDialog, DialogButton } from "../../components/ui/Dialog";
import { getWebClientCache, getWebMediaCache } from "../../lib/webClientCache";
import { SettingsRow, SettingsSection } from "./SettingsControls";

export function ClientCacheSettingsPanel({
  owners,
}: {
  owners?: ClientCacheSettingsOwners;
}) {
  const { data, actions } = useClientCacheSettings(
    owners ?? {
      cache: getWebClientCache(),
      covers: getWebMediaCache(),
    },
  );
  const [confirmation, setConfirmation] =
    useState<ClientCacheClearTarget | null>(null);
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
      onRefresh={() => {
        void actions.refresh();
      }}
      onClear={clear}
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
  onRefresh,
  onClear,
  onCancelConfirmation,
  onConfirm,
}: {
  data: ClientCacheSettingsViewData;
  confirmation: ClientCacheClearTarget | null;
  onRefresh: () => void;
  onClear: (target: ClientCacheClearTarget) => void;
  onCancelConfirmation: () => void;
  onConfirm: () => void;
}) {
  const { t, formatter } = useI18n();
  const busy = data.busy !== null;
  const category = confirmation
    ? t(CLIENT_CACHE_CATEGORY_MESSAGES[confirmation])
    : "";
  return (
    <SettingsSection title={t("settings:clientCache.title")} icon={Database}>
      <SettingsRow
        title={t("settings:clientCache.categories.all")}
        description={t("settings:clientCache.usage", {
          used:
            data.totalUsedBytes === null
              ? t(
                  data.status === "loading"
                    ? "common:status.loading"
                    : "settings:clientCache.unknown",
                )
              : formatter.formatFileSize(data.totalUsedBytes),
          limit: formatter.formatFileSize(data.totalLimitBytes),
        })}
      >
        <DialogButton
          variant="secondary"
          disabled={
            busy || (data.status === "loading" && data.rows.length === 0)
          }
          onClick={() => onClear("all")}
        >
          {t("settings:clientCache.clearAll")}
        </DialogButton>
      </SettingsRow>
      <div
        role="status"
        aria-live="polite"
        className="text-sm text-text-secondary"
      >
        {busy ? (
          <span className="flex items-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            {t("common:status.loading")}
          </span>
        ) : null}
        {data.feedback
          ? t(
              data.feedback === "cleared"
                ? "settings:clientCache.cleared"
                : "settings:clientCache.failure",
            )
          : null}
      </div>
      {data.status === "unavailable" ? (
        <div role="status" className="space-y-2 text-sm text-text-muted">
          <p>{t("settings:clientCache.unavailable")}</p>
          <DialogButton variant="secondary" disabled={busy} onClick={onRefresh}>
            {t("common:actions.refresh")}
          </DialogButton>
        </div>
      ) : null}
      <ConfirmDialog
        isOpen={confirmation !== null}
        title={t("settings:clientCache.clearTitle", { category })}
        message={t(clientCacheClearMessage(confirmation ?? "all"), {
          category,
        })}
        confirmText={t("common:actions.clear")}
        confirmVariant="danger"
        onClose={onCancelConfirmation}
        onConfirm={onConfirm}
      />
    </SettingsSection>
  );
}
