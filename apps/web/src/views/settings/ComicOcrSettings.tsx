import { useState, useRef } from "react";
import { useCacheAdmission } from "@noquitlingo/shared";
import { useClientCapabilities } from "@noquitlingo/shared/client-policy";
import { authService } from "@noquitlingo/api";
import { useI18n } from "@noquitlingo/i18n/react";
import { useFeatureEnabled } from "../../hooks/useFeatureEnabled";
import { getWebClientCache } from "../../lib/webClientCache";
import { Button, ConfirmDialog } from "../../components/ui";
import { useScopedToast } from "../../components/ui/Toast";
import {
  setComicOcrProvider,
  useComicOcrModel,
  useComicOcrProvider,
  rememberDeviceComicPage,
  type DeviceComicOcr,
} from "../../utils/deviceComicOcr";
import {
  useDeviceComicBatch,
  resetDeviceComicBatch,
} from "../comic/deviceComicBatch";
import { Select, SettingsRow } from "./SettingsControls";

const name = "PaddleOCR-VL 1.8";

export function ComicOcrSettings({ api }: { api: DeviceComicOcr }) {
  const { scope, epoch } = useCacheAdmission(getWebClientCache());
  const enabled = useFeatureEnabled("comics");
  const locked = useClientCapabilities()?.features.ocr?.state === "locked";
  if (!scope || !enabled || locked) return null;
  return <ComicOcrOptions key={epoch} scope={scope} api={api} />;
}

export function ComicOcrOptions({
  scope,
  api,
}: {
  scope: string;
  api: DeviceComicOcr;
}) {
  const { t, formatter } = useI18n();
  const { showScopedToast, dismissScopedToast } = useScopedToast("comic-ocr");
  const provider = useComicOcrProvider(scope);
  const device = provider === "device";
  const { status, refresh } = useComicOcrModel(device ? api : undefined);
  const [confirm, setConfirm] = useState<"clear" | "remove">();
  const batch = useDeviceComicBatch(scope);
  const [pending, setPending] = useState<
    "clear" | "remove" | "install" | "cancel"
  >();
  const currentOperation = useRef(0);
  const installing = status?.installing || pending === "install";
  const busy = Boolean(pending || installing || batch?.status === "running");
  const [retry, setRetry] = useState(false);
  const title = t("content:comic.device.title");
  const removing = confirm === "remove";
  const clearLabel = t("content:comic.device.clear");
  const progress = status?.bytes
    ? Math.min(1, status.received / status.bytes)
    : 0;
  const act = async (action: "clear" | "remove" | "install" | "cancel") => {
    const current = authService.captureLocalAdmissionGuard();
    dismissScopedToast();
    const operation = ++currentOperation.current;
    setPending(action);
    setRetry(false);
    try {
      if (action === "install") await api.install();
      else if (action === "cancel") await api.cancelInstall();
      else if (action === "remove") await api.removeModel();
      else {
        if (!(await authService.getVerifiedLocalSubject(scope)) || !current())
          throw new Error();
        await api.clearResults(scope);
        if (current()) {
          resetDeviceComicBatch();
          rememberDeviceComicPage(scope, null);
          showScopedToast(t("content:comic.device.cleared"), "success");
        }
      }
    } catch {
      if (!current() || operation !== currentOperation.current) return;
      setRetry(action === "install");
      showScopedToast(
        t(
          action === "install"
            ? "settings:web.podcast.transcription.installFailed"
            : action === "cancel"
              ? "settings:web.podcast.transcription.cancelFailed"
              : "content:comic.device.failed",
        ),
        "error",
      );
    } finally {
      if (current() && operation === currentOperation.current) {
        setPending(undefined);
        setConfirm(undefined);
        refresh();
      }
    }
  };

  return (
    <>
      <SettingsRow
        title={title}
        description={device ? t("content:comic.device.privacy") : undefined}
      >
        <div role="group" aria-label={title} className="w-full md:w-auto">
          <Select
            value={provider}
            options={["server", "device"]}
            getOptionLabel={(option) =>
              t(
                option === "device"
                  ? "settings:web.podcast.transcription.device"
                  : "settings:server.sectionTitle",
              )
            }
            onChange={(option) => {
              if (option !== "device" && option !== "server") return;
              dismissScopedToast();
              try {
                setComicOcrProvider(scope, option);
              } catch {
                showScopedToast(t("settings:web.actionFailure.title"), "error");
              }
            }}
          />
        </div>
      </SettingsRow>
      {device && (
        <div
          data-settings-row=""
          className="-mt-2.5 ms-1 min-w-0 space-y-3 border-s-2 border-border-subtle ps-5 text-sm text-text-secondary"
        >
          <div
            role="group"
            aria-label={name}
            className="flex flex-wrap items-center justify-between gap-3"
          >
            <div className="min-w-0 space-y-1">
              <bdi dir="ltr" className="block font-medium text-text-primary">
                {name}
              </bdi>
              <div className="flex flex-wrap items-center gap-2 text-xs text-text-muted">
                {status === undefined ? (
                  <span role="status">{t("common:status.loading")}</span>
                ) : status === null ? (
                  <span role="status">{t("content:comic.ocrUnavailable")}</span>
                ) : (
                  <>
                    <span>
                      {formatter.formatNumber(status.bytes / 1_000_000_000, {
                        style: "unit",
                        unit: "gigabyte",
                        maximumFractionDigits: 2,
                      })}
                    </span>
                    {installing ? (
                      <span
                        role="progressbar"
                        aria-label={t("podcast:downloads.progress", {
                          title: name,
                        })}
                        aria-valuenow={Math.round(progress * 100)}
                        className="inline-flex items-center gap-2 tabular-nums"
                      >
                        <span className="h-1 w-24 overflow-hidden rounded-full bg-border-default">
                          <span
                            className="block h-full rounded-full bg-action-primary-bg motion-safe:transition-[width]"
                            style={{ width: `${progress * 100}%` }}
                          />
                        </span>
                        {formatter.formatNumber(progress, { style: "percent" })}
                      </span>
                    ) : status.installed ? (
                      <span>
                        {t("settings:web.podcast.transcription.installed")}
                      </span>
                    ) : null}
                  </>
                )}
              </div>
            </div>
            {status === null ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={refresh}
              >
                {t("common:actions.retry")}
              </Button>
            ) : installing ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={pending === "cancel"}
                onClick={() => void act("cancel")}
              >
                {t("common:actions.cancel")}
              </Button>
            ) : status?.installed ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => setConfirm("remove")}
              >
                {t("settings:web.podcast.transcription.remove")}
              </Button>
            ) : status ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void act("install")}
              >
                {t(
                  retry
                    ? "common:actions.retry"
                    : "podcast:player.download.add",
                )}
              </Button>
            ) : null}
          </div>
          {status?.hasResults && (
            <button
              type="button"
              disabled={busy}
              className="rounded text-start text-xs font-medium text-text-secondary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              onClick={() => setConfirm("clear")}
            >
              {clearLabel}
            </button>
          )}
        </div>
      )}
      {confirm && (
        <ConfirmDialog
          isOpen
          title={
            removing
              ? t("settings:web.podcast.transcription.removeTitle", {
                  model: name,
                })
              : clearLabel
          }
          message={t(
            removing
              ? "content:comic.device.removeMessage"
              : "content:comic.device.clearMessage",
          )}
          confirmText={t(
            removing
              ? "settings:web.podcast.transcription.remove"
              : "common:actions.clear",
          )}
          confirmDisabled={busy}
          cancelDisabled={Boolean(pending)}
          confirmVariant="danger"
          onClose={() => setConfirm(undefined)}
          onConfirm={() => act(confirm)}
        />
      )}
    </>
  );
}
