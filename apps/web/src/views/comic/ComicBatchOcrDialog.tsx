import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import { message as describeMessage } from "@lumoralingo/i18n";
import {
  getComicOcrItemJob,
  startComicOcrItemJob,
  subscribeComicOcrItemJob,
  type ContentOcrJobResponse,
} from "../../api/comic";
import { refreshCapabilitiesOnRejection } from "@lumoralingo/shared/client-policy";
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
