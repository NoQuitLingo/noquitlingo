import { useEffect, useMemo, useState } from "react";
import { authService } from "@noquitlingo/api";
import { useI18n } from "@noquitlingo/i18n/react";
import { usePodcastAlignmentOffset } from "@noquitlingo/shared";
import { useOptionalToast } from "../../components/ui/Toast";
import {
  updateDesktopPodcastSubtitleAlignment,
  type DesktopAudioRecord,
  type DesktopPodcastSubtitleAlignment,
} from "../../utils/desktopAudioLibrary";

export function useDesktopPodcastAlignmentOffset({
  identity,
  manualOffset,
  episodeId,
  download,
  transcriptRevision,
}: {
  identity: string | null;
  manualOffset: number;
  episodeId: number;
  download?: DesktopAudioRecord;
  transcriptRevision: string | null;
}) {
  const { t } = useI18n();
  const toast = useOptionalToast();
  const [written, setWritten] = useState<{
    download: DesktopAudioRecord;
    alignment: DesktopPodcastSubtitleAlignment | undefined;
  }>();
  const retained = useMemo(() => {
    if (!download) return null;
    const isCurrent = authService.captureLocalAdmissionGuard();
    const onSaveError = () => {
      if (isCurrent())
        toast?.addToast(t("player:alignment.unavailable"), "warning");
    };
    const save = (
      update: Parameters<typeof updateDesktopPodcastSubtitleAlignment>[2],
    ) => {
      if (!isCurrent()) return;
      try {
        const result = updateDesktopPodcastSubtitleAlignment(
          episodeId,
          download,
          update,
        );
        if (!result) return;
        setWritten({ download, alignment: result.subtitleAlignment });
        void result.persisted.catch(onSaveError);
      } catch {
        onSaveError();
      }
    };
    const exactRevision =
      identity && transcriptRevision && transcriptRevision !== "missing"
        ? transcriptRevision
        : null;
    return {
      invalidateOutdated: () => {
        if (exactRevision) {
          save((previous) =>
            previous?.transcriptRevision === exactRevision
              ? previous
              : undefined,
          );
        }
      },
      apply: (offsetSeconds: number, isSameSource?: () => boolean) => {
        if (
          exactRevision &&
          Number.isFinite(offsetSeconds) &&
          (!isSameSource || isSameSource())
        )
          save(() => ({ transcriptRevision: exactRevision, offsetSeconds }));
      },
      adjust: (delta: number) => {
        if (!Number.isFinite(delta)) return;
        save((previous) =>
          previous && previous.transcriptRevision === transcriptRevision
            ? {
                ...previous,
                offsetSeconds:
                  Math.round((previous.offsetSeconds + delta) * 10) / 10,
              }
            : previous,
        );
      },
      clear: () => save(() => undefined),
    };
  }, [download, episodeId, identity, t, toast, transcriptRevision]);
  useEffect(() => {
    retained?.invalidateOutdated();
  }, [retained]);
  const temporary = usePodcastAlignmentOffset(
    retained ? null : identity,
    manualOffset,
  );
  if (!retained) return temporary;

  const saved =
    written && written.download === download
      ? written.alignment
      : download?.subtitleAlignment;
  const offset =
    identity && saved && saved.transcriptRevision === transcriptRevision
      ? saved.offsetSeconds
      : null;
  const { apply, adjust, clear } = retained;
  return {
    seconds: offset ?? manualOffset,
    isAutomatic: offset !== null,
    apply,
    adjust,
    clear,
  };
}
