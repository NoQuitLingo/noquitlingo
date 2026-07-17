export type PodcastPlaybackErrorDialogProps = {
  visible: boolean;
  title: string;
  message: string;
  canRetry: boolean;
  onDismiss: () => void;
  onRetry: () => void;
};
