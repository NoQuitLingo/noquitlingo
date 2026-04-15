import {
  isTranscriptActiveStatus,
  type TranscriptVisualState,
} from "../../components/podcast/transcriptStatus";

export type TranscriptConfirmRequest = {
  title: string;
  message: string;
  confirmText: string;
  onConfirm: () => void | Promise<void>;
};

type TranscriptActionControllerOptions = {
  navigate: () => void;
  showProgress: () => void;
  startTranscription: (forceRestart: boolean) => void;
  openConfirm: (request: TranscriptConfirmRequest) => void;
};

export function createTranscriptActionController(
  status: TranscriptVisualState,
  {
    navigate,
    showProgress,
    startTranscription,
    openConfirm,
  }: TranscriptActionControllerOptions,
) {
  const onPrimaryAction = () => {
    if (status === "completed") {
      navigate();
      return;
    }

    if (isTranscriptActiveStatus(status)) {
      showProgress();
      return;
    }

    startTranscription(false);
  };

  const onLongPressAction =
    status === "completed"
      ? () => {
          openConfirm({
            title: "Regenerate transcript?",
            message:
              "This will start AI transcription again. Intensive listening will be unavailable until the new transcript finishes.",
            confirmText: "Retranscribe",
            onConfirm: () => startTranscription(true),
          });
        }
      : isTranscriptActiveStatus(status)
        ? () => {
            openConfirm({
              title: "Restart transcription task?",
              message:
                "Use this only if the current transcription appears stuck.",
              confirmText: "Force restart",
              onConfirm: () => startTranscription(true),
            });
          }
        : undefined;

  return {
    onPrimaryAction,
    onLongPressAction,
  };
}
