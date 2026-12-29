import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useI18n } from "@noquitlingo/i18n/react";
import { message as describeMessage } from "@noquitlingo/i18n";
import {
  getComicOcrItemJob,
  startComicOcrItemJob,
  subscribeComicOcrItemJob,
  type ContentOcrJobResponse,
} from "../../api/comic";
import { refreshCapabilitiesOnRejection } from "@noquitlingo/shared/client-policy";
import {
  useDeviceComicBatch,
  startDeviceComicBatch,
  cancelDeviceComicBatch,
} from "./deviceComicBatch";
import { ConfirmDialog } from "../../components/ui";
import { useToast } from "../../components/ui/Toast";
import { resolveWebActionFailure } from "../../utils/actionFailureReporting";

export function ComicBatchOcrDialog({
  canSubmit,
  sourceId,
  title,
  onClose,
}: {
  canSubmit: boolean;
  sourceId: string;
  title: string;
  onClose: () => void;
}) {
  const { t, formatter } = useI18n();
  const { addToast } = useToast();
  const [job, setJob] = useState<ContentOcrJobResponse | null>();
  const [starting, setStarting] = useState(false);
  const latestStart = useRef(false);
  const alive = useRef(false);
  const showFailure = (error: unknown) => {
    addToast(
      resolveWebActionFailure(
        error,
        {
          messageDescriptor: describeMessage(
            "content:comic.ocrUnavailableServer",
          ),
        },
        { operation: "comic.ocr.item", severity: "warning" },
      ).message,
      "warning",
    );
  };
  const onReadFailure = useEffectEvent(showFailure);

  useEffect(() => {
    alive.current = true;
    const controller = new AbortController();
    let observed = false;
    const unsubscribe = subscribeComicOcrItemJob(sourceId, (nextJob) => {
      observed = true;
      setJob(nextJob);
    });
    void getComicOcrItemJob(sourceId, { signal: controller.signal }).then(
      (result) => {
        if (!controller.signal.aborted && !observed) setJob(result.job ?? null);
      },
      (error: unknown) => {
        if (!controller.signal.aborted && !observed) {
          setJob(null);
          onReadFailure(error);
        }
      },
    );
    return () => {
      alive.current = false;
      controller.abort();
      unsubscribe();
    };
  }, [sourceId]);

  const active = job?.status === "queued" || job?.status === "processing";
  const submit = async () => {
    if (!canSubmit || latestStart.current || active || job === undefined)
      return;
    latestStart.current = true;
    setStarting(true);
    try {
      const accepted = await refreshCapabilitiesOnRejection(
        startComicOcrItemJob(sourceId, title),
      );
      if (alive.current) setJob(accepted);
    } catch (error) {
      if (alive.current) showFailure(error);
    } finally {
      latestStart.current = false;
      if (alive.current) setStarting(false);
    }
  };

  const status =
    starting || job === undefined
      ? t("content:comic.ocrWorking")
      : job?.status === "queued"
        ? t("content:comic.ocrQueued")
        : job?.status === "processing"
          ? t("content:comic.ocrProgress", {
              progress: formatter.formatNumber(job.progress_percent / 100, {
                style: "percent",
                maximumFractionDigits: 0,
              }),
            })
          : job?.status === "cancelled"
            ? t("content:comic.ocrCancelled")
            : job?.status === "failed" ||
                (job?.failed_targets &&
                  !job.ready_targets &&
                  !job.no_text_targets)
              ? t("content:comic.ocrFailed")
              : job?.status === "completed"
                ? t("content:comic.ocrJobReady")
                : null;

  return (
    <ConfirmDialog
      isOpen
      onClose={onClose}
      onConfirm={submit}
      title={t("content:comic.ocrWholeComic")}
      confirmText={t(
        job && !active ? "content:comic.ocrRetry" : "content:comic.ocrScan",
      )}
      cancelText={t("common:actions.close")}
      confirmDisabled={!canSubmit || starting || active || job === undefined}
      cancelDisabled={false}
      message={
        <div className="space-y-2">
          <p className="font-medium">{title}</p>
          {status ? <p role="status">{status}</p> : null}
          {job && !active && job.total_targets > 0 ? (
            <p>
              {t("content:comic.ocrJobSummary", {
                ready: formatter.formatNumber(job.ready_targets),
                noText: formatter.formatNumber(job.no_text_targets),
                failed: formatter.formatNumber(job.failed_targets),
              })}
            </p>
          ) : null}
        </div>
      }
    />
  );
}

export function DeviceComicBatchOcrDialog({
  scope,
  sourceId,
  title,
  onClose,
}: {
  scope: string;
  sourceId: string;
  title: string;
  onClose: () => void;
}) {
  const { t, formatter } = useI18n();
  const batch = useDeviceComicBatch(scope);
  const job = batch?.sourceId === sourceId ? batch : undefined;
  const running = job?.status === "running";
  const otherRunning = !job && batch?.status === "running";
  const count = job ? job.ready + job.noText + job.failed : 0;
  const status = otherRunning
    ? t("content:comic.ocrWorking")
    : !job
      ? t("content:comic.device.privacy")
      : job.status === "modelNeeded"
        ? t("content:comic.device.modelNeeded")
        : job.status === "original"
          ? t("content:comic.device.original")
          : job.status === "failed"
            ? t("content:comic.ocrFailed")
            : job.status === "cancelled"
              ? t("content:comic.ocrCancelled")
              : job.status === "completed"
                ? t("content:comic.ocrJobReady")
                : job.total
                  ? t("content:comic.ocrProgress", {
                      progress: formatter.formatNumber(count / job.total, {
                        style: "percent",
                        maximumFractionDigits: 0,
                      }),
                    })
                  : t("content:comic.ocrWorking");
  return (
    <ConfirmDialog
      isOpen
      title={t("content:comic.device.book")}
      onClose={onClose}
      onConfirm={() =>
        running
          ? cancelDeviceComicBatch(scope, sourceId)
          : startDeviceComicBatch(scope, sourceId, job?.status === "completed")
      }
      confirmText={t(
        running
          ? "common:actions.cancel"
          : job?.status === "completed"
            ? "content:comic.device.rescan"
            : job
              ? "common:actions.retry"
              : "content:comic.ocrScan",
      )}
      cancelText={t("common:actions.close")}
      cancelDisabled={false}
      confirmDisabled={otherRunning}
      message={
        <div className="space-y-2">
          <p className="font-medium">
            <bdi>{title}</bdi>
          </p>
          <div role="status" className="flex flex-wrap justify-between gap-2">
            <span>{status}</span>
            {job && job.total > 0 ? (
              <bdi dir="ltr" className="tabular-nums">
                {formatter.formatNumber(count)} /{" "}
                {formatter.formatNumber(job.total)}
              </bdi>
            ) : null}
          </div>
          {job && job.total > 0 ? (
            <>
              <div className="h-1 overflow-hidden rounded-full bg-border-default">
                <div
                  className="h-full rounded-full bg-action-primary-bg motion-safe:transition-[width]"
                  style={{ width: `${(100 * count) / job.total}%` }}
                />
              </div>
              <p>
                {t("content:comic.ocrJobSummary", {
                  ready: formatter.formatNumber(job.ready),
                  noText: formatter.formatNumber(job.noText),
                  failed: formatter.formatNumber(job.failed),
                })}
              </p>
            </>
          ) : null}
        </div>
      }
    />
  );
}
