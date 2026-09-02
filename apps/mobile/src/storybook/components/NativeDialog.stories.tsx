import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import { NativeDialogRenderer } from "../../components/ui/NativeDialogRenderer";
import type { NativeDialogRequest } from "../../components/ui/nativeDialog";
import { SurfaceCard } from "../../components/ui";
import { getPodcastPlaybackErrorMessage } from "../../features/podcast/playerControls";
import { getPodcastTranscriptionFailureFeedback } from "../../features/podcast/podcastTranscriptionFeedback";
import { getAudiobookTranscriptionFailureFeedback } from "../../features/transcription/transcriptionFailureFeedback";

const meta = {
  title: "Components/Mobile/Native Dialog",
};

export default meta;

const makeRequest = (id: number, failure: unknown): NativeDialogRequest => ({
  id,
  kind: "alert",
  ...getPodcastTranscriptionFailureFeedback(failure),
  confirmLabel: "OK",
  role: "default",
});

function DialogReviewSurface({
  request,
  title = "Podcast transcription feedback",
}: {
  request: NativeDialogRequest;
  title?: string;
}) {
  const [visible, setVisible] = useState(true);

  return (
    <View className="min-h-[420px] justify-center gap-4">
      <SurfaceCard variant="subtle" className="gap-2">
        <Text className="text-text-primary text-base font-bold">{title}</Text>
        <Text className="text-text-secondary text-sm leading-5">
          The platform-native alert is rendered over this review surface.
        </Text>
      </SurfaceCard>
      <Pressable
        accessibilityRole="button"
        className="items-center rounded-xl bg-action-primary-bg px-4 py-3"
        onPress={() => setVisible(true)}
      >
        <Text className="text-text-inverse text-sm font-bold">Show dialog</Text>
      </Pressable>
      <NativeDialogRenderer
        request={request}
        visible={visible}
        onResolve={() => setVisible(false)}
      />
    </View>
  );
}

export const PodcastTranscriptionUnavailable = {
  render: () => (
    <DialogReviewSurface
      request={makeRequest(1, {
        status: 503,
        message: "Transcription provider is disabled.",
      })}
    />
  ),
};

export const PodcastTranscriptionFailureDetail = {
  render: () => (
    <DialogReviewSurface
      request={makeRequest(2, {
        status: 400,
        message: "The uploaded file is not a supported audio format.",
      })}
    />
  ),
};

export const AudiobookTranscriptionUnavailable = {
  render: () => (
    <DialogReviewSurface
      title="Audiobook transcription feedback"
      request={{
        id: 3,
        kind: "alert",
        ...getAudiobookTranscriptionFailureFeedback({
          status: 503,
          details: {
            code: "transcription_runtime_unavailable",
            message:
              "Audiobook transcription is not configured on this server.",
          },
        }),
        confirmLabel: "OK",
        role: "default",
      }}
    />
  ),
};

export const PodcastPlaybackInterrupted = {
  render: () => (
    <DialogReviewSurface
      title="Recoverable podcast playback feedback"
      request={{
        id: 4,
        kind: "confirm",
        title: "Playback interrupted",
        message: getPodcastPlaybackErrorMessage("network_timeout"),
        confirmLabel: "Retry",
        cancelLabel: "Not now",
        role: "default",
      }}
    />
  ),
};

export const PodcastAudioUnavailable = {
  render: () => (
    <DialogReviewSurface
      title="Unavailable podcast audio feedback"
      request={{
        id: 5,
        kind: "alert",
        title: "Audio unavailable",
        message: getPodcastPlaybackErrorMessage("source"),
        confirmLabel: "OK",
        role: "default",
      }}
    />
  ),
};
