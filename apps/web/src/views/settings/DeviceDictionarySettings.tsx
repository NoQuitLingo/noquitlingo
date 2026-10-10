import { useState } from "react";
import { FolderPlus, MoreHorizontal, Loader2 } from "lucide-react";
import { useModalFocus } from "../../hooks/useModalFocus";
import { Button, Select } from "../../components/ui";
import { useI18n } from "@lumoralingo/i18n/react";
import { useDeviceDictionaryCatalog } from "@lumoralingo/shared/local-dictionaries/view-model";
import { dictionaryRequestId } from "@lumoralingo/shared/local-dictionaries/reader";
import type { DeviceFolder } from "@lumoralingo/shared/local-dictionaries";
const stateKeys = {
  ready: "dictionary:linked.states.ready",
  preparing: "dictionary:linked.states.preparing",
  missing: "dictionary:linked.states.missing",
  "permission-required": "dictionary:linked.states.permissionRequired",
  unsupported: "dictionary:linked.states.unsupported",
  error: "dictionary:linked.states.error",
} as const;
/** Device-profile choices never enter account-synced settings or server imports. */
export function DeviceDictionarySettings() {
  const { t, formatter } = useI18n();
  const port = window.lumoraDesktop?.localDictionaries;
  const model = useDeviceDictionaryCatalog(port?.available ? port : undefined);
  const [remove, setRemove] = useState<DeviceFolder>();
  const [expanded, setExpanded] = useState<string>();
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
  const refresh = (folderId: string) =>
    void model.actions.perform({
      operation: "refresh",
      folderId,
      requestId: dictionaryRequestId(),
    });
  const reconnect = (folderId: string) =>
    void model.actions.perform({
      operation: "reconnect",
      folderId,
      requestId: dictionaryRequestId(),
    });
  const move = (id: string, delta: number) => {
    const ids = sources.map((source) => source.installationId);
    const from = ids.indexOf(id),
      to = from + delta;
    if (from < 0 || to < 0 || to >= ids.length) return;
    [ids[from], ids[to]] = [ids[to], ids[from]];
    void model.actions.perform({ operation: "order", installationIds: ids });
  };
  const options = (id: string, name: string) => (
    <Button
      type="button"
      size="icon"
      variant="ghost"
      aria-label={t("dictionary:linked.optionsFor", { name })}
      aria-expanded={expanded === id}
      onClick={() => setExpanded(expanded === id ? undefined : id)}
    >
      <MoreHorizontal aria-hidden="true" className="h-4 w-4" />
    </Button>
  );
  return (
    <section
      data-device-dictionary-settings
      className="space-y-4 rounded-2xl border border-border-default bg-surface-card p-5"
      aria-label={t("dictionary:linked.title")}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-text-primary">
            {t("dictionary:linked.title")}
          </h2>
          <p className="mt-1 text-xs text-text-muted">
            {t(
              catalog?.policy === "selected-online"
                ? "dictionary:linked.selectedOnline"
                : "dictionary:linked.localOnly",
            )}
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          icon={FolderPlus}
          disabled={busy}
          onClick={() =>
            void model.actions.perform({
              operation: "link",
              requestId: dictionaryRequestId(),
            })
          }
        >
          {t("dictionary:linked.link")}
        </Button>
      </div>
      <p className="text-sm text-text-secondary">
        {t("dictionary:linked.description")}
      </p>
      {busy && (
        <div
          role="status"
          className="flex items-center gap-2 text-sm text-text-muted"
        >
          <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
          <span>{t("dictionary:linked.states.preparing")}</span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={model.actions.cancel}
          >
            {t("common:actions.cancel")}
          </Button>
        </div>
      )}
      {code && code !== "cancelled" && (
        <p role="alert" className="text-sm text-status-error-fg">
          {t(
            code === "unsupported"
              ? "dictionary:linked.unsupportedProvider"
              : "dictionary:linked.error",
          )}
        </p>
      )}
      {catalog?.operation?.partial && (
        <p role="status" className="text-sm text-text-secondary">
          {t("dictionary:linked.partial")}
        </p>
      )}
      {!catalog?.folders.length && (
        <p className="rounded-xl bg-surface-subtle p-4 text-sm text-text-muted">
          {t("dictionary:linked.empty")}
        </p>
      )}
      {catalog?.folders.map((folder) => (
        <div key={folder.folderId} className="space-y-2">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 py-2">
              <h3
                dir="auto"
                className="break-words text-sm font-medium text-text-primary"
              >
                {folder.label}
              </h3>
              {folder.status !== "ready" && (
                <p
                  role="status"
                  className="mt-1 text-xs text-status-warning-fg"
                >
                  {t(stateKeys[folder.status])}
                </p>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {folder.status !== "ready" && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => reconnect(folder.folderId)}
                >
                  {t("dictionary:linked.reconnect")}
                </Button>
              )}
              {options(folder.folderId, folder.label)}
            </div>
          </div>
          {expanded === folder.folderId && (
            <div className="flex flex-wrap gap-2 rounded-lg bg-surface-subtle p-2">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => refresh(folder.folderId)}
              >
                {t("common:actions.refresh")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => setRemove(folder)}
              >
                {t("dictionary:linked.remove")}
              </Button>
            </div>
          )}
          <div className="divide-y divide-border-default overflow-hidden rounded-xl border border-border-default">
            {!sources.some((source) => source.folderId === folder.folderId) && (
              <p className="p-3 text-sm text-text-muted">
                {t("dictionary:linked.noDictionaries")}
              </p>
            )}
            {sources
              .filter((source) => source.folderId === folder.folderId)
              .map((source) => (
                <article key={source.installationId} className="p-3">
                  <div className="flex items-start justify-between gap-3">
                    <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-3">
                      <input
                        type="checkbox"
                        aria-label={source.title}
                        checked={source.enabled}
                        disabled={
                          busy ||
                          (!source.enabled && source.status === "unsupported")
                        }
                        className="mt-1 h-4 w-4 shrink-0 accent-action-primary-bg"
                        onChange={(event) =>
                          void model.actions.perform({
                            operation: "enabled",
                            installationId: source.installationId,
                            enabled: event.target.checked,
                          })
                        }
                      />
                      <span className="min-w-0">
                        <span
                          dir="auto"
                          className="block break-words text-sm font-medium text-text-primary"
                        >
                          {source.title}
                        </span>
                        <span
                          role={
                            source.status === "preparing" ? "status" : undefined
                          }
                          className="mt-1 flex items-center gap-1.5 text-xs text-text-muted"
                        >
                          {source.status === "preparing" && (
                            <Loader2
                              aria-hidden="true"
                              className="h-3 w-3 animate-spin"
                            />
                          )}
                          {t(
                            !source.enabled && source.status === "ready"
                              ? "dictionary:linked.off"
                              : stateKeys[source.status],
                          )}
                        </span>
                      </span>
                    </label>
                    {source.enabled && source.status === "error" && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() =>
                          void model.actions.perform({
                            operation: "rebuild",
                            installationId: source.installationId,
                            requestId: dictionaryRequestId(),
                          })
                        }
                      >
                        {t("common:actions.retry")}
                      </Button>
                    )}
                    {options(source.installationId, source.title)}
                  </div>
                  {expanded === source.installationId && (
                    <div className="mt-3 space-y-3 rounded-lg bg-surface-subtle p-3 text-sm text-text-secondary">
                      <p className="text-xs text-text-muted">
                        {t("dictionary:linked.sizes", {
                          content: formatter.formatNumber(
                            Number(source.contentBytes),
                          ),
                          index: formatter.formatNumber(
                            Number(source.indexBytes),
                          ),
                        })}
                      </p>
                      {source.warnings.length > 0 && (
                        <p className="text-xs">
                          {t("dictionary:linked.compatibility")}
                        </p>
                      )}
                      <Select
                        aria-label={t("dictionary:linked.appTheme")}
                        value={source.themeMode}
                        disabled={busy}
                        options={[
                          {
                            value: "app",
                            label: t("dictionary:linked.appTheme"),
                          },
                          {
                            value: "dictionary",
                            label: t("dictionary:linked.preserveColors"),
                          },
                        ]}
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
                      />
                      {sources.length > 1 && (
                        <div className="flex flex-wrap gap-1">
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={
                              busy ||
                              sources[0]?.installationId ===
                                source.installationId
                            }
                            onClick={() => move(source.installationId, -1)}
                          >
                            {t("dictionary:linked.priorityUp")}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={
                              busy ||
                              sources.at(-1)?.installationId ===
                                source.installationId
                            }
                            onClick={() => move(source.installationId, 1)}
                          >
                            {t("dictionary:linked.priorityDown")}
                          </Button>
                        </div>
                      )}
                    </div>
                  )}
                  {source.status === "missing" && folder.status === "ready" && (
                    <Button
                      type="button"
                      size="sm"
                      variant="text"
                      disabled={busy}
                      onClick={() => refresh(folder.folderId)}
                    >
                      {t("common:actions.refresh")}
                    </Button>
                  )}
                </article>
              ))}
          </div>
        </div>
      ))}
      <details className="border-t border-border-default pt-3 text-sm text-text-secondary">
        <summary className="cursor-pointer py-1 font-medium text-text-secondary">
          {t("dictionary:linked.advanced")}
        </summary>
        <div className="mt-3 space-y-3">
          <Select
            label={t("dictionary:linked.policy")}
            value={catalog?.policy ?? "local-only"}
            disabled={busy || !catalog}
            options={[
              { value: "local-only", label: t("dictionary:linked.localOnly") },
              {
                value: "selected-online",
                label: t("dictionary:linked.selectedOnline"),
              },
            ]}
            onChange={(event) =>
              void model.actions.perform({
                operation: "policy",
                policy:
                  event.target.value === "selected-online"
                    ? "selected-online"
                    : "local-only",
              })
            }
          />
          <p className="text-xs">
            {t(
              catalog?.policy === "selected-online"
                ? "dictionary:linked.onlineHint"
                : "dictionary:linked.localOnlyHint",
            )}
          </p>
          <p className="text-xs text-text-muted">
            {t("dictionary:linked.profileHint")}
          </p>
          <p className="text-xs text-text-muted">
            {t("dictionary:linked.experimental")}
          </p>
        </div>
      </details>
      {remove && (
        <div
          ref={confirmRef}
          tabIndex={-1}
          role="alertdialog"
          aria-modal="true"
          aria-label={t("dictionary:linked.removeTitle")}
          className="space-y-3 rounded-xl border border-border-default bg-surface-subtle p-4 text-sm text-text-primary"
        >
          <p>
            {t("dictionary:linked.removeConfirm", { folder: remove.label })}
          </p>
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              variant="danger"
              disabled={busy}
              onClick={() => {
                const folderId = remove.folderId;
                setRemove(undefined);
                void model.actions.perform({ operation: "unlink", folderId });
              }}
            >
              {t("dictionary:linked.remove")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setRemove(undefined)}
            >
              {t("common:actions.cancel")}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
