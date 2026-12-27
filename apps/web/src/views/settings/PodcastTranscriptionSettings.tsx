import {
  useCallback,
  useEffect,
  useEffectEvent,
  useReducer,
  useState,
} from "react";
import { message, type MessageKey } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import type {
  PodcastModelId,
  PodcastTranscriptionApi,
} from "../../../../desktop/src/shared/podcastTranscription";
import { Button, ConfirmDialog } from "../../components/ui";
import { RetryIconButton } from "../../components/ui/RetryIconButton";
import { useScopedToast } from "../../components/ui/Toast";
import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../../utils/actionFailureReporting";
import {
  podcastModelNames as modelNames,
  setPodcastDevicePreferences,
  usePodcastDevicePreferences,
  type PodcastDevicePreferences,
} from "../../utils/devicePodcast";
import { Select, SettingsRow } from "./SettingsControls";

// A multi-GB download can outlive the Settings route. Reattach to its completion
// rather than offering a second install when the user comes back.
type Install = {
  model: PodcastModelId;
  done: Promise<void | { error: unknown }>;
  received: number;
  cancelling: boolean;
};
const installs = new WeakMap<PodcastTranscriptionApi, Install>();

function useDeviceList<T>(load: () => Promise<T[]>, operation: string) {
  const [result, setResult] = useState<{
    items: T[] | null;
    version: number;
  }>();
  const [version, refresh] = useReducer((value: number) => value + 1, 0);
  useEffect(() => {
    let current = true;
    void load().then(
      (items) => {
        if (current) setResult({ items, version });
      },
      (error) => {
        if (!current) return;
        reportWebActionFailure(error, { operation });
        setResult({ items: null, version });
      },
    );
    return () => {
      current = false;
    };
  }, [load, operation, version]);
  return {
    items: result?.items,
    loading: result?.version !== version,
    refresh,
  };
}

function useTranscriptionFeedback() {
  const { formatMessage } = useI18n();
  const { showScopedToast, dismissScopedToast } = useScopedToast(
    "podcast-transcription",
  );
  const showFailure = (error: unknown, key: MessageKey) => {
    const feedback = resolveWebActionFailure(
      error,
      { messageDescriptor: message(key) },
      { operation: key },
    );
    if (feedback.category !== "cancelled") {
      showScopedToast(formatMessage(feedback.messageDescriptor), "error");
    }
  };
  return { showFailure, dismiss: dismissScopedToast };
}

export function PodcastTranscriptionSettings({
  api,
}: {
  api: PodcastTranscriptionApi;
}) {
  const { t } = useI18n();
  const preferences = usePodcastDevicePreferences();
  const feedback = useTranscriptionFeedback();
  const save = (patch: Partial<PodcastDevicePreferences>) => {
    feedback.dismiss();
    try {
      setPodcastDevicePreferences(patch);
    } catch (error) {
      feedback.showFailure(error, "settings:web.actionFailure.title");
    }
  };
  const title = t("settings:web.podcast.transcription.title");
  return (
    <>
      <SettingsRow title={title}>
        <div role="group" aria-label={title} className="w-full md:w-auto">
          <Select
            options={["cloud", "device"]}
            value={preferences.provider}
            getOptionLabel={(value) =>
              t(
                value === "device"
                  ? "settings:web.podcast.transcription.device"
                  : "settings:web.podcast.transcription.cloud",
              )
            }
            onChange={(provider) => {
              if (provider === "cloud" || provider === "device")
                save({ provider });
            }}
          />
        </div>
      </SettingsRow>
      {preferences.provider === "device" && (
        <DeviceOptions
          api={api}
          preferences={preferences}
          save={save}
          feedback={feedback}
        />
      )}
    </>
  );
}

function DeviceOptions({
  api,
  preferences,
  save,
  feedback,
}: {
  api: PodcastTranscriptionApi;
  preferences: PodcastDevicePreferences;
  save: (patch: Partial<PodcastDevicePreferences>) => void;
  feedback: ReturnType<typeof useTranscriptionFeedback>;
}) {
  const { t, formatter } = useI18n();
  const models = useDeviceList(api.models, "podcast.transcription.models");
  const devices = useDeviceList(api.devices, "podcast.transcription.devices");
  const [install, setInstall] = useState(() => installs.get(api));
  const [removal, setRemoval] = useState<PodcastModelId>();
  const [removing, setRemoving] = useState(false);

  const track = useCallback(
    (next: Install) => {
      installs.set(api, next);
      setInstall(next);
    },
    [api],
  );
  const finish = useEffectEvent((result: void | { error: unknown }) => {
    setInstall(undefined);
    if (result && !install?.cancelling)
      feedback.showFailure(
        result.error,
        "settings:web.podcast.transcription.installFailed",
      );
    models.refresh();
  });
  const pending = install?.done;
  useEffect(() => {
    if (!pending) return;
    let current = true;
    const unsubscribe = api.subscribe((event) => {
      const task = installs.get(api);
      if (
        event.type === "install" &&
        task?.done === pending &&
        event.model === task.model
      )
        track({ ...task, received: event.received });
    });
    void pending.then((result) => {
      if (current) finish(result);
    });
    return () => {
      current = false;
      unsubscribe();
    };
  }, [api, pending, track]);

  const download = (model: PodcastModelId) => {
    feedback.dismiss();
    track({
      model,
      received: 0,
      cancelling: false,
      done: api
        .install(model)
        .catch((error: unknown) => ({ error }))
        .finally(() => installs.delete(api)),
    });
  };
  const cancel = async (task: Install) => {
    feedback.dismiss();
    track({ ...task, cancelling: true });
    try {
      await api.cancelInstall(task.model);
    } catch (error) {
      const active = installs.get(api);
      if (active?.done !== task.done) return;
      track({ ...active, cancelling: false });
      feedback.showFailure(
        error,
        "settings:web.podcast.transcription.cancelFailed",
      );
    }
  };
  const remove = async () => {
    if (!removal) return;
    feedback.dismiss();
    setRemoving(true);
    try {
      await api.removeModel(removal);
      models.refresh();
    } catch (error) {
      feedback.showFailure(
        error,
        "settings:web.podcast.transcription.removeFailed",
      );
    } finally {
      setRemoving(false);
      setRemoval(undefined);
    }
  };

  const gpus =
    preferences.model === "faster-whisper-large-v3"
      ? []
      : (devices.items?.filter(({ id }) => id !== "cpu" && id !== "auto") ??
        []);
  const hardwareTitle = t("settings:web.podcast.transcription.hardware");
  return (
    <>
      <fieldset
        data-settings-row=""
        aria-label={t("settings:web.podcast.transcription.model")}
        className="-mt-2.5 ms-1 min-w-0 border-s-2 border-border-subtle ps-5"
      >
        <div className="divide-y divide-border-subtle text-sm text-text-secondary">
          {models.items === undefined ? (
            <span role="status">{t("common:status.loading")}</span>
          ) : models.items === null ? (
            <div className="flex items-center gap-2" role="status">
              {t("settings:web.podcast.transcription.modelsFailed")}
              <RetryIconButton
                label={t("common:actions.refresh")}
                disabled={models.loading}
                onClick={models.refresh}
              />
            </div>
          ) : (
            models.items.map(({ id, installed, bytes }) => {
              const name = modelNames[id];
              const cpuOnly = id === "faster-whisper-large-v3";
              const downloading = install?.model === id;
              const progress = downloading ? install.received / bytes : 0;
              return (
                <div
                  key={id}
                  role="group"
                  aria-label={name}
                  className="flex flex-wrap items-center justify-between gap-2 py-3 first:pt-0 last:pb-0"
                >
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
                    <input
                      type="radio"
                      name="podcast-transcription-model"
                      aria-label={name}
                      className="size-4 shrink-0 accent-action-primary-bg"
                      disabled={
                        cpuOnly &&
                        !["cpu", "auto"].includes(preferences.hardware)
                      }
                      checked={preferences.model === id}
                      onChange={() => save({ model: id })}
                    />
                    <span className="min-w-0 flex-1 space-y-1">
                      <bdi
                        dir="ltr"
                        className="block font-medium text-text-primary"
                      >
                        {name}
                      </bdi>
                      <span className="flex flex-wrap items-center gap-x-2 text-xs text-text-muted">
                        {!downloading && (id === "nano" || id === "full") && (
                          <span>
                            {t(
                              id === "nano"
                                ? "desktop:firstRun.recommended"
                                : "settings:web.podcast.transcription.accuracy",
                            )}
                          </span>
                        )}
                        <span>
                          {t(
                            id === "fun-asr-nano-2512"
                              ? "settings:web.podcast.transcription.tokenTiming"
                              : "settings:web.podcast.transcription.wordTiming",
                          )}
                        </span>
                        {cpuOnly && (
                          <span>
                            {t("settings:web.podcast.transcription.cpuOnly")}
                          </span>
                        )}
                        <span>{formatter.formatFileSize(bytes)}</span>
                        {installed && (
                          <span>
                            {t("settings:web.podcast.transcription.installed")}
                          </span>
                        )}
                        {downloading && (
                          <span
                            role="progressbar"
                            aria-label={t("podcast:downloads.progress", {
                              title: name,
                            })}
                            aria-valuenow={Math.round(progress * 100)}
                            className="inline-flex items-center gap-2 tabular-nums"
                          >
                            <span className="h-0.5 w-20 overflow-hidden rounded-full bg-border-default">
                              <span
                                className="block h-full rounded-full bg-text-secondary motion-safe:transition-[width] motion-safe:duration-150 motion-safe:ease-linear"
                                style={{ width: `${progress * 100}%` }}
                              />
                            </span>
                            {formatter.formatNumber(progress, {
                              style: "percent",
                            })}
                          </span>
                        )}
                      </span>
                    </span>
                  </label>
                  {downloading ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={install.cancelling}
                      aria-label={t("podcast:actions.cancelDownload", {
                        title: name,
                      })}
                      onClick={() => void cancel(install)}
                    >
                      {t("common:actions.cancel")}
                    </Button>
                  ) : installed ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={models.loading}
                      onClick={() => setRemoval(id)}
                    >
                      {t("settings:web.podcast.transcription.remove")}
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={Boolean(install) || models.loading}
                      aria-label={t("podcast:actions.downloadNamed", {
                        title: name,
                      })}
                      onClick={() => download(id)}
                    >
                      {t("podcast:player.download.add")}
                    </Button>
                  )}
                </div>
              );
            })
          )}
        </div>
      </fieldset>
      <SettingsRow
        subordinate
        title={hardwareTitle}
        description={
          devices.items === null
            ? t("settings:web.podcast.transcription.devicesFailed")
            : undefined
        }
      >
        <div
          className="flex w-full items-center gap-2"
          role="group"
          aria-label={hardwareTitle}
        >
          {devices.items === null && (
            <RetryIconButton
              label={t("common:actions.refresh")}
              description={t(
                "settings:web.podcast.transcription.devicesFailed",
              )}
              disabled={devices.loading}
              onClick={devices.refresh}
            />
          )}
          <Select
            mode="dropdown"
            wrapLabels
            options={["auto", "cpu", ...gpus.map(({ id }) => id)]}
            value={preferences.hardware}
            getOptionLabel={(value) => {
              if (value === "auto")
                return t("settings:web.podcast.transcription.auto");
              if (value === "cpu") return "CPU";
              return (
                gpus.find(({ id }) => id === value)?.name ??
                t(
                  devices.items === undefined
                    ? "common:status.loading"
                    : "settings:web.podcast.transcription.gpuUnavailable",
                )
              );
            }}
            onChange={(value) => save({ hardware: String(value) })}
          />
        </div>
      </SettingsRow>
      {removal && (
        <ConfirmDialog
          isOpen
          onClose={() => setRemoval(undefined)}
          onConfirm={remove}
          title={t("settings:web.podcast.transcription.removeTitle", {
            model: modelNames[removal],
          })}
          message={t("settings:web.podcast.transcription.removeMessage")}
          confirmText={t("settings:web.podcast.transcription.remove")}
          confirmDisabled={removing}
          confirmVariant="danger"
        />
      )}
    </>
  );
}
