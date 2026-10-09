import { useState } from "react";
import { useModalFocus } from "../../hooks/useModalFocus";
import { useI18n } from "@lumoralingo/i18n/react";
import { useDeviceDictionaryCatalog } from "@lumoralingo/shared/local-dictionaries/view-model";
import { dictionaryRequestId } from "@lumoralingo/shared/local-dictionaries/reader";
import type {
  DeviceFolder,
  DeviceSourceState,
} from "@lumoralingo/shared/local-dictionaries";
const stateKeys = {
  ready: "dictionary:linked.states.ready",
  preparing: "dictionary:linked.states.preparing",
  missing: "dictionary:linked.states.missing",
  "permission-required": "dictionary:linked.states.permissionRequired",
  unsupported: "dictionary:linked.states.unsupported",
  error: "dictionary:linked.states.error",
} as const;
/** Independent native profile settings; no auth/API/cache/import capability is
 * consulted, and no locator/selection enters account-synced preferences. */
export function DeviceDictionarySettings() {
  const { t, formatter } = useI18n();
  const port = window.lumoraDesktop?.localDictionaries;
  const model = useDeviceDictionaryCatalog(port?.available ? port : undefined);
  const [remove, setRemove] = useState<DeviceFolder>();
  const confirmRef = useModalFocus<HTMLDivElement>({
    open: Boolean(remove),
    onClose: () => setRemove(undefined),
    focusContainerOnOpen: true,
  });
  if (!port?.available || model.data.catalog?.supported === false) return null;
  const { catalog, busy, code } = model.data;
  const sources = [...(catalog?.sources ?? [])].sort(
    (a, b) => a.order - b.order,
  );
  const move = (id: string, delta: number) => {
    const ids = sources.map((source) => source.installationId);
    const from = ids.indexOf(id),
      to = from + delta;
    if (from < 0 || to < 0 || to >= ids.length) return;
    [ids[from], ids[to]] = [ids[to], ids[from]];
    void model.actions.perform({ operation: "order", installationIds: ids });
  };
  return (
    <section
      data-device-dictionary-settings
      className="space-y-3 rounded-xl border border-border-default bg-surface-canvas p-4"
      aria-label={t("dictionary:linked.title")}
    >
      <h2 className="text-lg font-semibold text-text-primary">
        {t("dictionary:linked.title")}
      </h2>
      <p className="text-sm text-text-secondary">
        {t("dictionary:linked.description")}
      </p>
      <p className="text-xs text-text-muted">
        {t("dictionary:linked.profileHint")}
      </p>
      <p className="text-xs text-text-muted">
        {t("dictionary:linked.experimental")}
      </p>
      <button
        type="button"
        disabled={busy}
        className="rounded border border-border-default px-3 py-2 text-action-primary-bg"
        onClick={() =>
          void model.actions.perform({
            operation: "link",
            requestId: dictionaryRequestId(),
          })
        }
      >
        {t("dictionary:linked.link")}
      </button>
      {busy && (
        <div role="status" className="flex items-center gap-3">
          <span>{t("dictionary:status.preparing")}</span>
          <button type="button" onClick={model.actions.cancel}>
            {t("common:actions.cancel")}
          </button>
        </div>
      )}
      {code && code !== "cancelled" && (
        <p role="alert" className="text-sm text-text-secondary">
          {t(
            code === "unsupported"
              ? "dictionary:linked.unsupportedProvider"
              : "dictionary:linked.error",
          )}
        </p>
      )}
      {catalog?.operation?.partial && (
        <p role="status" className="text-xs text-text-secondary">
          {t("dictionary:linked.partial")}
        </p>
      )}
      <label className="block text-sm text-text-primary">
        {t("dictionary:linked.policy")}
        <select
          disabled={busy || !catalog}
          value={catalog?.policy ?? "local-only"}
          onChange={(event) =>
            void model.actions.perform({
              operation: "policy",
              policy:
                event.target.value === "selected-online"
                  ? "selected-online"
                  : "local-only",
            })
          }
          className="ms-2 rounded border border-border-default bg-surface-card p-2"
        >
          <option value="local-only">{t("dictionary:linked.localOnly")}</option>
          <option value="selected-online">
            {t("dictionary:linked.selectedOnline")}
          </option>
        </select>
      </label>
      <p className="text-xs text-text-secondary">
        {t(
          catalog?.policy === "selected-online"
            ? "dictionary:linked.onlineHint"
            : "dictionary:linked.localOnlyHint",
        )}
      </p>
      {!catalog?.folders.length && (
        <p className="text-sm text-text-muted">
          {t("dictionary:linked.empty")}
        </p>
      )}
      {catalog?.folders.map((folder) => (
        <div
          key={folder.folderId}
          className="space-y-2 border-t border-border-default pt-3"
        >
          <h3 dir="auto" className="font-medium text-text-primary">
            {folder.label}
          </h3>
          <p className="text-xs text-text-muted">
            {t(stateKeys[folder.status])}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void model.actions.perform({
                  operation: "refresh",
                  folderId: folder.folderId,
                  requestId: dictionaryRequestId(),
                })
              }
            >
              {t("common:actions.refresh")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void model.actions.perform({
                  operation: "reconnect",
                  folderId: folder.folderId,
                  requestId: dictionaryRequestId(),
                })
              }
            >
              {t("dictionary:linked.reconnect")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setRemove(folder)}
            >
              {t("dictionary:linked.remove")}
            </button>
          </div>
          {sources
            .filter((source) => source.folderId === folder.folderId)
            .map((source) => (
              <article
                key={source.installationId}
                className="space-y-2 rounded border border-border-default p-3"
              >
                <label className="flex items-center gap-2 text-text-primary">
                  <input
                    type="checkbox"
                    checked={source.enabled}
                    disabled={busy}
                    onChange={(event) =>
                      void model.actions.perform({
                        operation: "enabled",
                        installationId: source.installationId,
                        enabled: event.target.checked,
                      })
                    }
                  />
                  <span dir="auto">{source.title}</span>
                </label>
                <p className="text-xs text-text-secondary">
                  {t(stateKeys[source.status as DeviceSourceState])}
                </p>
                <p className="text-xs text-text-muted">
                  {t("dictionary:linked.sizes", {
                    content: formatter.formatNumber(
                      Number(source.contentBytes),
                    ),
                    index: formatter.formatNumber(Number(source.indexBytes)),
                  })}
                </p>
                {source.warnings.length > 0 && (
                  <p className="text-xs text-text-secondary">
                    {t("dictionary:linked.compatibility")}
                  </p>
                )}
                <div className="flex flex-wrap gap-3 text-sm">
                  <button
                    type="button"
                    disabled={
                      busy ||
                      sources[0]?.installationId === source.installationId
                    }
                    onClick={() => move(source.installationId, -1)}
                  >
                    {t("dictionary:linked.priorityUp")}
                  </button>
                  <button
                    type="button"
                    disabled={
                      busy ||
                      sources.at(-1)?.installationId === source.installationId
                    }
                    onClick={() => move(source.installationId, 1)}
                  >
                    {t("dictionary:linked.priorityDown")}
                  </button>
                  <button
                    type="button"
                    disabled={busy || !source.enabled}
                    onClick={() =>
                      void model.actions.perform({
                        operation: "rebuild",
                        installationId: source.installationId,
                        requestId: dictionaryRequestId(),
                      })
                    }
                  >
                    {t("dictionary:linked.rebuild")}
                  </button>
                  <select
                    aria-label={t("dictionary:linked.appTheme")}
                    value={source.themeMode}
                    disabled={busy}
                    onChange={(event) =>
                      void model.actions.perform({
                        operation: "theme",
                        installationId: source.installationId,
                        themeMode:
                          event.target.value === "dictionary"
                            ? "dictionary"
                            : "app",
                      })
                    }
                    className="rounded border border-border-default bg-surface-card p-2"
                  >
                    <option value="app">
                      {t("dictionary:linked.appTheme")}
                    </option>
                    <option value="dictionary">
                      {t("dictionary:linked.preserveColors")}
                    </option>
                  </select>
                </div>
              </article>
            ))}
        </div>
      ))}
      {remove && (
        <div
          ref={confirmRef}
          tabIndex={-1}
          role="alertdialog"
          aria-modal="true"
          aria-label={t("dictionary:linked.removeTitle")}
          className="space-y-3 rounded border border-border-default bg-surface-card p-3"
        >
          <p>
            {t("dictionary:linked.removeConfirm", { folder: remove.label })}
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              const folderId = remove.folderId;
              setRemove(undefined);
              void model.actions.perform({ operation: "unlink", folderId });
            }}
          >
            {t("dictionary:linked.remove")}
          </button>
          <button type="button" onClick={() => setRemove(undefined)}>
            {t("common:actions.cancel")}
          </button>
        </div>
      )}
    </section>
  );
}
