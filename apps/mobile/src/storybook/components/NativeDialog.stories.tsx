import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { message as describeMessage } from "@noquitlingo/i18n";
import {
  CLIENT_CACHE_CATEGORY_MESSAGES,
  clientCacheClearMessage,
} from "@noquitlingo/shared";

import { NativeDialogRenderer } from "../../components/ui/NativeDialogRenderer";
import type { PresentedNativeDialogRequest } from "../../components/ui/NativeDialogRenderer.types";
import { NativeNoticeCard } from "../../components/ui/NativeNoticeHost";
import { SurfaceCard } from "../../components/ui/SurfaceCard";
import { getPodcastPlaybackErrorMessage } from "../../features/podcast/playerControls";
import { getPodcastTranscriptionFailureFeedback } from "../../features/podcast/podcastTranscriptionFeedback";
import {
  getAudiobookTranscriptionFailureFeedback,
  type TranscriptionFailureFeedback,
} from "../../features/transcription/transcriptionFailureFeedback";
import { getMobileI18nRuntime } from "../../i18n/mobileI18n";
import { useMobileTheme } from "../../theme/mobileThemeContext";

const meta = {
  title: "Components/Mobile/Native Dialog",
  parameters: { layout: "fullscreen" },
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
  recoveryMessage,
}: {
  request: PresentedNativeDialogRequest;
  title?: string;
  recoveryMessage?: string;
}) {
  const { surfaces } = useMobileTheme();
  const [visible, setVisible] = useState(true);
  const [recovered, setRecovered] = useState(false);

  return (
    <View
      className="flex-1 min-h-[420px] justify-center gap-4 bg-surface-canvas p-4"
      style={surfaces.page}
    >
      <SurfaceCard variant="subtle" className="gap-2">
        <Text className="text-text-primary text-base font-bold">{title}</Text>
        <Text className="text-text-secondary text-sm leading-5">
          Dismiss the dialog, then use Show dialog to review it again.
        </Text>
      </SurfaceCard>
      <Pressable
        accessibilityRole="button"
        className="items-center rounded-xl bg-action-primary-bg px-4 py-3"
        onPress={() => {
          setRecovered(false);
          setVisible(true);
        }}
      >
        <Text className="text-action-primary-fg text-sm font-bold">
          Show dialog
        </Text>
      </Pressable>
      {recovered && recoveryMessage ? (
        <NativeNoticeCard
          notice={{
            id: request.id,
            title: "Ready to play",
            message: recoveryMessage,
            tone: "success",
            durationMs: 4500,
          }}
          onPress={() => setRecovered(false)}
        />
      ) : null}
      {visible ? (
        <NativeDialogRenderer
          request={request}
          visible
          onResolve={(confirmed) => {
            setVisible(false);
            if (confirmed && recoveryMessage) setRecovered(true);
          }}
        />
      ) : null}
    </View>
  );
}

export const PodcastTranscriptionUnavailable = {
  parameters: { theme: "light" },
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
  parameters: { theme: "light" },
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
  parameters: { theme: "light" },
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
  parameters: { theme: "light" },
  render: () => (
    <DialogReviewSurface
      title="Recoverable podcast playback feedback"
      recoveryMessage="Your audio is available again. Your listening position is unchanged."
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
  parameters: { theme: "light" },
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
  parameters: { theme: "light" },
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

export const PodcastTranscriptionUnavailableDark = {
  ...PodcastTranscriptionUnavailable,
  parameters: { theme: "dark" },
};

export const PodcastTranscriptionFailureDetailDark = {
  ...PodcastTranscriptionFailureDetail,
  parameters: { theme: "dark" },
};

export const AudiobookTranscriptionUnavailableDark = {
  ...AudiobookTranscriptionUnavailable,
  parameters: { theme: "dark" },
};

export const PodcastPlaybackInterruptedDark = {
  ...PodcastPlaybackInterrupted,
  parameters: { theme: "dark" },
};

export const PodcastAudioUnavailableDark = {
  ...PodcastAudioUnavailable,
  parameters: { theme: "dark" },
};

export const ClientCacheClearAllConfirmationDark = {
  ...ClientCacheClearAllConfirmation,
  parameters: { theme: "dark" },
};
