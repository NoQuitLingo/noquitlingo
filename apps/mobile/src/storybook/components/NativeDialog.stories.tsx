import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { message as describeMessage } from "@lumoralingo/i18n";
import {
  CLIENT_CACHE_CATEGORY_MESSAGES,
  clientCacheClearMessage,
} from "@lumoralingo/shared";

import { NativeDialogRenderer } from "../../components/ui/NativeDialogRenderer";
import type { PresentedNativeDialogRequest } from "../../components/ui/NativeDialogRenderer.types";
import { SurfaceCard } from "../../components/ui";
import { getPodcastPlaybackErrorMessage } from "../../features/podcast/playerControls";
import { getPodcastTranscriptionFailureFeedback } from "../../features/podcast/podcastTranscriptionFeedback";
import {
  getAudiobookTranscriptionFailureFeedback,
  type TranscriptionFailureFeedback,
} from "../../features/transcription/transcriptionFailureFeedback";
import { getMobileI18nRuntime } from "../../i18n/mobileI18n";

const meta = {
  title: "Components/Mobile/Native Dialog",
};

export default meta;

const localizeTranscriptionFeedback = (
  feedback: TranscriptionFailureFeedback,
) => {
  const runtime = getMobileI18nRuntime();
  return {
    title: runtime.formatMessage(feedback.title),
    message: runtime.formatMessage(feedback.message),
  };
};

const makeRequest = (
  id: number,
  failure: unknown,
): PresentedNativeDialogRequest => ({
  id,
  kind: "alert",
  ...localizeTranscriptionFeedback(
    getPodcastTranscriptionFailureFeedback(failure),
  ),
  confirmLabel: "OK",
  role: "default",
});

function DialogReviewSurface({
  request,
  title = "Podcast transcription feedback",
}: {
  request: PresentedNativeDialogRequest;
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
        ...localizeTranscriptionFeedback(
          getAudiobookTranscriptionFailureFeedback({
            status: 503,
            details: {
              code: "transcription_runtime_unavailable",
              message:
                "Audiobook transcription is not configured on this server.",
            },
          }),
        ),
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
        message: getMobileI18nRuntime().formatMessage(
          getPodcastPlaybackErrorMessage("network_timeout"),
        ),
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
        message: getMobileI18nRuntime().formatMessage(
          getPodcastPlaybackErrorMessage("source"),
        ),
        confirmLabel: "OK",
        role: "default",
      }}
    />
  ),
};

export const ClientCacheClearAllConfirmation = {
  render: () => {
    const runtime = getMobileI18nRuntime();
    const category = runtime.formatMessage(
      describeMessage(CLIENT_CACHE_CATEGORY_MESSAGES.all),
    );
    return (
      <DialogReviewSurface
        title="Client cache clear confirmation"
        request={{
          id: 6,
          kind: "confirm",
          title: runtime.formatMessage(
            describeMessage("settings:clientCache.clearTitle", { category }),
          ),
          message: runtime.formatMessage(
            describeMessage(clientCacheClearMessage("all"), { category }),
          ),
          confirmLabel: runtime.formatMessage(
            describeMessage("common:actions.clear"),
          ),
          role: "default",
        }}
      />
    );
  },
};

export const ClientCacheClearAllConfirmationDark = {
  ...ClientCacheClearAllConfirmation,
  parameters: { theme: "dark" },
};
