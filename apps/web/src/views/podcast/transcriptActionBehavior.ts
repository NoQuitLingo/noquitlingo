import {
  message as describeMessage,
  type MessageDescriptor,
} from "@noquitlingo/i18n";
import {
  isTranscriptActiveStatus,
  type TranscriptVisualState,
} from "../../components/podcast/transcriptStatus";

export type TranscriptConfirmRequest = {
  title: MessageDescriptor;
  message: MessageDescriptor;
  confirmText: MessageDescriptor;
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
            title: describeMessage(
              "podcast:feed.transcript.confirmRegenerateTitle",
            ),
            message: describeMessage(
              "podcast:feed.transcript.confirmRegenerateMessage",
            ),
            confirmText: describeMessage(
              "podcast:feed.transcript.confirmRegenerateAction",
            ),
            onConfirm: () => startTranscription(true),
          });
        }
      : isTranscriptActiveStatus(status)
        ? () => {
            openConfirm({
              title: describeMessage(
                "podcast:feed.transcript.confirmRestartTitle",
              ),
              message: describeMessage(
                "podcast:feed.transcript.confirmRestartMessage",
              ),
              confirmText: describeMessage(
                "podcast:feed.transcript.confirmRestartAction",
              ),
              onConfirm: () => startTranscription(true),
            });
          }
        : undefined;

  return {
    onPrimaryAction,
    onLongPressAction,
  };
}
