import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  FolderPlus,
  HardDrive,
  GripVertical,
  MoreHorizontal,
  Loader2,
} from "lucide-react";
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Button } from "../../components/ui";
import { ConfirmDialog, Dialog } from "../../components/ui/Dialog";
import { DictionaryResourceAssignments } from "./DictionaryResourceAssignments";
import { useI18n } from "@lumoralingo/i18n/react";
import { authService } from "@lumoralingo/api";
import {
  useDeviceDictionaryCatalog,
  type OnlineDictionarySelectionControls,
} from "@lumoralingo/shared/local-dictionaries/view-model";
import { dictionaryRequestId } from "@lumoralingo/shared/local-dictionaries/reader";
import type {
  DeviceFolder,
  DeviceSource,
} from "@lumoralingo/shared/local-dictionaries";
const stateKeys = {
  ready: "dictionary:linked.states.ready",
  preparing: "dictionary:linked.states.preparing",
  missing: "dictionary:linked.states.missing",
  "permission-required": "dictionary:linked.states.permissionRequired",
  unsupported: "dictionary:linked.states.unsupported",
  error: "dictionary:linked.states.error",
} as const;
type Selection =
  { kind: "folder" | "source"; id: string } | { kind: "folders" };

/** Keep event-only consent actions behind a React child boundary. */
function OnlineDictionaryContent({
  renderSources,
  controls,
}: {
  renderSources: (controls: OnlineDictionarySelectionControls) => ReactNode;
  controls: OnlineDictionarySelectionControls;
}) {
  return renderSources(controls);
}

function DictionarySourceRow({
  source,
  folderLabel,
  busy,
  canReorder,
  onToggle,
  onOptions,
  onRetry,
}: {
  source: DeviceSource;
  folderLabel?: string;
  busy: boolean;
  canReorder: boolean;
  onToggle: (enabled: boolean) => void;
  onOptions: () => void;
  onRetry?: () => void;
}) {
  const { t } = useI18n();
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
  } = useSortable({ id: source.installationId, disabled: !canReorder });
  return (
    <article
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className="flex items-start gap-2 bg-surface-card p-3 hover:bg-surface-raisedHover"
    >
      <button
        ref={setActivatorNodeRef}
        type="button"
        aria-label={t("settings:web.dictionary.source.reorder", {
          name: source.title,
        })}
        title={t("settings:web.dictionary.source.dragToReorder")}
        disabled={!canReorder}
        className="inline-flex h-10 w-8 shrink-0 touch-none cursor-grab items-center justify-center rounded-lg text-text-muted hover:bg-surface-raisedHover active:cursor-grabbing disabled:cursor-default"
        {...attributes}
        {...(canReorder ? listeners : {})}
      >
        <GripVertical aria-hidden="true" className="h-4 w-4" />
      </button>
      <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-3 py-1">
        <span className="min-w-0 flex-1">
          <span
            dir="auto"
            className="block break-words text-sm font-medium text-text-primary"
          >
            <span className="flex items-start gap-2">
              <span className="flex h-5 shrink-0 items-center">
                <HardDrive
                  aria-hidden="true"
                  className="h-3.5 w-3.5 text-text-muted"
                />
              </span>
              {source.title}
            </span>
          </span>
          <span
            role={source.status === "preparing" ? "status" : undefined}
            className="mt-1 flex items-center gap-1.5 text-xs text-text-muted"
          >
            {source.status === "preparing" && (
              <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" />
            )}
            {t(
              !source.enabled && source.status === "ready"
                ? "dictionary:linked.off"
                : stateKeys[source.status],
            )}
          </span>
          {source.resourcesConfigured === false && (
            <span className="mt-1 block text-xs text-text-secondary">
              {t("dictionary:linked.resources.required")}
            </span>
          )}
          {folderLabel && (
            <span className="mt-1 block text-xs text-text-muted">
              {folderLabel}
            </span>
          )}
        </span>
        <input
          type="checkbox"
          aria-label={source.title}
          aria-description={t("dictionary:linked.title")}
          checked={source.enabled}
          disabled={
            busy || (!source.enabled && source.status === "unsupported")
          }
          className="mt-1 h-6 w-6 shrink-0 accent-action-primary-bg"
          onChange={(event) => onToggle(event.target.checked)}
        />
      </label>
      {onRetry && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={onRetry}
        >
          {t("common:actions.retry")}
        </Button>
      )}
      <Button
        type="button"
        size="icon"
        variant="ghost"
        aria-label={t("dictionary:linked.optionsFor", { name: source.title })}
        aria-haspopup="dialog"
        onClick={onOptions}
      >
        <MoreHorizontal aria-hidden="true" className="h-4 w-4" />
      </Button>
    </article>
  );
}

/** Unified management; device choices never enter account-synced settings. */
export function DeviceDictionarySettings({
  onlineSources,
}: {
  onlineSources?: {
    hasSources: boolean;
    content: (controls: OnlineDictionarySelectionControls) => ReactNode;
  };
} = {}) {
  const { t, formatter } = useI18n();
  const port = window.lumoraDesktop?.localDictionaries;
  const model = useDeviceDictionaryCatalog(port?.available ? port : undefined);
  const [remove, setRemove] = useState<DeviceFolder>();
  const [selection, setSelection] = useState<Selection>();
  const [onlineConsent, setOnlineConsent] = useState(false);
  const [onlinePending, setOnlinePending] = useState(false);
  const onlinePendingRef = useRef(false);
  const onlineConfirmation = useRef<((confirmed: boolean) => void) | undefined>(
    undefined,
  );
  const lifetime = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => {
      controller.abort();
      onlineConfirmation.current?.(false);
      onlineConfirmation.current = undefined;
    };
  }, []);
  const { catalog, busy, code } = model.data;
  const { perform } = model.actions;
  const sources = useMemo(
    () => [...(catalog?.sources ?? [])].sort((a, b) => a.order - b.order),
    [catalog?.sources],
  );
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );
  const selectedSource =
    selection?.kind === "source"
      ? sources.find((source) => source.installationId === selection.id)
      : undefined;
  const selectedFolder =
    selection?.kind === "folder"
      ? catalog?.folders.find((folder) => folder.folderId === selection.id)
      : undefined;
  const optionsTitle =
    selectedSource?.title ??
    selectedFolder?.label ??
    (selection?.kind === "folders"
      ? t("dictionary:linked.folders")
      : undefined);
  const refresh = (folderId: string) =>
    void perform({
      operation: "refresh",
      folderId,
      requestId: dictionaryRequestId(),
    });
  const options = (kind: "folder" | "source", id: string, name: string) => (
    <Button
      type="button"
      size="icon"
      variant="ghost"
      aria-label={t("dictionary:linked.optionsFor", { name })}
      aria-haspopup="dialog"
      onClick={() => setSelection({ kind, id })}
    >
      <MoreHorizontal aria-hidden="true" className="h-4 w-4" />
    </Button>
  );
  const deviceAvailable =
    Boolean(port?.available) && catalog?.supported !== false;
  const finishOnlineConsent = (confirmed: boolean) => {
    const finish = onlineConfirmation.current;
    onlineConfirmation.current = undefined;
    setOnlineConsent(false);
    finish?.(confirmed);
  };
  const onlineAllowed = model.data.lookupPolicy === "selected-online";
  const enableOnline = useCallback<OnlineDictionarySelectionControls["enable"]>(
    async (saveSelection) => {
      if (onlinePendingRef.current || (deviceAvailable && (!catalog || busy)))
        return false;
      const signal = lifetime.current?.signal;
      const currentAccount = authService.captureRuntimeGuard();
      onlinePendingRef.current = true;
      setOnlinePending(true);
      try {
        if (deviceAvailable && !onlineAllowed) {
          const accepted = await new Promise<boolean>((resolve) => {
            onlineConfirmation.current = resolve;
            setOnlineConsent(true);
          });
          if (!accepted) return false;
        }
        if (signal?.aborted || !currentAccount()) return false;
        // Commit the explicit selection before granting network permission.
        await saveSelection();
        if (signal?.aborted || !currentAccount()) return false;
        return !deviceAvailable || onlineAllowed
          ? true
          : await perform({ operation: "policy", policy: "selected-online" });
      } finally {
        onlinePendingRef.current = false;
        if (!signal?.aborted) setOnlinePending(false);
      }
    },
    [busy, catalog, deviceAvailable, onlineAllowed, perform],
  );
  const disableOnline = useCallback(
    () =>
      deviceAvailable
        ? perform({ operation: "policy", policy: "local-only" })
        : Promise.resolve(true),
    [deviceAvailable, perform],
  );
  const onlineControls: OnlineDictionarySelectionControls = {
    allowed: onlineAllowed,
    ready: !deviceAvailable || Boolean(catalog && !busy && !onlinePending),
    enable: enableOnline,
    disable: disableOnline,
  };
  const hasSources = sources.length > 0 || Boolean(onlineSources?.hasSources);
  if (!deviceAvailable && !onlineSources) return null;
  return (
    <section
      data-device-dictionary-settings
      className="space-y-4 rounded-2xl border border-border-default bg-surface-card p-5"
      aria-label={t("settings:dictionaries.title")}
    >
      <div data-dictionary-settings-toolbar className="flex items-center gap-3">
        <h2 className="min-w-0 flex-1 text-base font-semibold text-text-primary">
          {t("settings:dictionaries.title")}
        </h2>
        {deviceAvailable && (
          <Button
            type="button"
            size="sm"
            icon={FolderPlus}
            aria-label={t("dictionary:linked.link")}
            disabled={busy}
            onClick={() =>
              void perform({
                operation: "link",
                requestId: dictionaryRequestId(),
              })
            }
          >
            {t("common:actions.add")}
          </Button>
        )}
        {Boolean(catalog?.folders.length) && (
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label={t("dictionary:linked.folders")}
            aria-haspopup="dialog"
            onClick={() => setSelection({ kind: "folders" })}
          >
            <MoreHorizontal aria-hidden="true" className="h-4 w-4" />
          </Button>
        )}
      </div>
      {busy && (
        <div
          role="status"
          data-dictionary-operation-progress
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
      {!hasSources && (
        <div className="rounded-xl bg-surface-subtle p-4 text-sm text-text-muted">
          {!deviceAvailable && (
            <p className="font-medium text-text-primary">
              {t("dictionary:unavailable.title")}
            </p>
          )}
          <p>
            {t(
              deviceAvailable
                ? "dictionary:linked.description"
                : "dictionary:unavailable.description",
            )}
          </p>
        </div>
      )}
      {catalog?.folders
        .filter((folder) => folder.status !== "ready")
        .map((folder) => (
          <div
            key={folder.folderId}
            className="flex items-center justify-between gap-3"
          >
            <div className="min-w-0">
              <h3
                dir="auto"
                className="break-words text-sm font-medium text-text-secondary"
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
                  onClick={() =>
                    void perform({
                      operation: "reconnect",
                      folderId: folder.folderId,
                      requestId: dictionaryRequestId(),
                    })
                  }
                >
                  {t("dictionary:linked.reconnect")}
                </Button>
              )}
              {options("folder", folder.folderId, folder.label)}
            </div>
          </div>
        ))}
      {catalog?.folders.length && !sources.length ? (
        <p className="text-sm text-text-muted">
          {t("dictionary:linked.noDictionaries")}
        </p>
      ) : null}
      {(sources.length > 0 || onlineSources) && (
        <div
          data-dictionary-source-list
          className={
            hasSources
              ? "overflow-hidden rounded-xl border border-border-default"
              : undefined
          }
        >
          {sources.length > 0 && (
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={({ active, over }) => {
                if (busy || !over || active.id === over.id) return;
                const from = sources.findIndex(
                  (source) => source.installationId === active.id,
                );
                const to = sources.findIndex(
                  (source) => source.installationId === over.id,
                );
                if (from >= 0 && to >= 0)
                  void perform({
                    operation: "order",
                    installationIds: arrayMove(sources, from, to).map(
                      (source) => source.installationId,
                    ),
                  });
              }}
            >
              <SortableContext
                items={sources.map((source) => source.installationId)}
                strategy={verticalListSortingStrategy}
              >
                <div className="divide-y divide-border-default">
                  {sources.map((source) => (
                    <DictionarySourceRow
                      key={source.installationId}
                      source={source}
                      folderLabel={
                        (catalog?.folders.length ?? 0) > 1
                          ? catalog?.folders.find(
                              (folder) => folder.folderId === source.folderId,
                            )?.label
                          : undefined
                      }
                      busy={busy}
                      canReorder={!busy && sources.length > 1}
                      onToggle={(enabled) =>
                        void perform({
                          operation: "enabled",
                          installationId: source.installationId,
                          enabled,
                        })
                      }
                      onOptions={() =>
                        setSelection({
                          kind: "source",
                          id: source.installationId,
                        })
                      }
                      onRetry={
                        source.enabled && source.status === "error"
                          ? () =>
                              void perform({
                                operation: "rebuild",
                                installationId: source.installationId,
                                requestId: dictionaryRequestId(),
                              })
                          : undefined
                      }
                    />
                  ))}
                </div>
              </SortableContext>
            </DndContext>
          )}
          {onlineSources && (
            <div
              className={
                sources.length > 0 && onlineSources.hasSources
                  ? "border-t border-border-default"
                  : undefined
              }
            >
              <OnlineDictionaryContent
                renderSources={onlineSources.content}
                controls={onlineControls}
              />
            </div>
          )}
        </div>
      )}
      <Dialog
        isOpen={Boolean(optionsTitle)}
        onClose={() => setSelection(undefined)}
        title={optionsTitle}
        presentation="responsive-sheet"
      >
        {selection?.kind === "folders" && (
          <div className="space-y-2">
            {catalog?.folders.map((folder) => (
              <div
                key={folder.folderId}
                className="flex items-center justify-between gap-3"
              >
                <span className="min-w-0 break-words text-sm text-text-primary">
                  {folder.label}
                </span>
                {options("folder", folder.folderId, folder.label)}
              </div>
            ))}
          </div>
        )}
        {selectedSource && (
          <div className="space-y-3">
            <fieldset className="space-y-2">
              <legend className="font-medium text-text-primary">
                {t("dictionary:linked.appearance")}
              </legend>
              <p className="text-xs text-text-muted">
                {t("dictionary:linked.appearanceHint")}
              </p>
              {(["app", "dictionary"] as const).map((mode) => (
                <label
                  key={mode}
                  className={`flex cursor-pointer items-center justify-between gap-3 rounded-xl p-3 text-sm text-text-primary ${selectedSource.themeMode === mode ? "bg-surface-subtle" : "bg-surface-card"}`}
                >
                  {t(
                    mode === "app"
                      ? "dictionary:linked.appTheme"
                      : "dictionary:linked.preserveColors",
                  )}
                  <input
                    type="radio"
                    name="dictionary-appearance"
                    value={mode}
                    checked={selectedSource.themeMode === mode}
                    disabled={busy}
                    className="h-4 w-4 accent-action-primary-bg"
                    onChange={() =>
                      void perform({
                        operation: "theme",
                        installationId: selectedSource.installationId,
                        themeMode: mode,
                      })
                    }
                  />
                </label>
              ))}
            </fieldset>
            {port && (
              <DictionaryResourceAssignments
                port={port}
                installationId={selectedSource.installationId}
              />
            )}
            <p className="text-xs text-text-muted">
              {t("dictionary:linked.sizes", {
                content: formatter.formatNumber(
                  Number(selectedSource.contentBytes),
                ),
                index: formatter.formatNumber(
                  Number(selectedSource.indexBytes),
                ),
              })}
            </p>
            {selectedSource.warnings.length > 0 && (
              <p className="text-xs text-text-secondary">
                {t("dictionary:linked.compatibility")}
              </p>
            )}
            {selectedSource.status === "missing" && (
              <Button
                type="button"
                size="sm"
                variant="text"
                disabled={busy}
                onClick={() => {
                  setSelection(undefined);
                  refresh(selectedSource.folderId);
                }}
              >
                {t("common:actions.refresh")}
              </Button>
            )}
          </div>
        )}
        {selectedFolder && (
          <div className="space-y-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setSelection(undefined);
                refresh(selectedFolder.folderId);
              }}
            >
              {t("common:actions.refresh")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="danger"
              disabled={busy}
              onClick={() => {
                setRemove(selectedFolder);
                setSelection(undefined);
              }}
            >
              {t("dictionary:linked.remove")}
            </Button>
          </div>
        )}
        {code && code !== "cancelled" && (
          <p role="alert" className="mt-3 text-sm text-status-error-fg">
            {t("dictionary:linked.error")}
          </p>
        )}
      </Dialog>
      <ConfirmDialog
        isOpen={onlineConsent}
        onClose={() => finishOnlineConsent(false)}
        onConfirm={() => finishOnlineConsent(true)}
        title={t("dictionary:linked.allowOnline")}
        message={t("dictionary:linked.onlineHint")}
      />
      <ConfirmDialog
        isOpen={Boolean(remove)}
        onClose={() => setRemove(undefined)}
        title={t("dictionary:linked.removeTitle")}
        message={t("dictionary:linked.removeConfirm", {
          folder: remove?.label ?? "",
        })}
        confirmText={t("dictionary:linked.remove")}
        confirmVariant="danger"
        confirmDisabled={busy}
        onConfirm={() => {
          if (!remove) return;
          const folderId = remove.folderId;
          setRemove(undefined);
          void perform({ operation: "unlink", folderId });
        }}
      />
    </section>
  );
}
