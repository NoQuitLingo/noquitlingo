import { Text, View } from "react-native";

import { NativeNoticeCard, SurfaceCard } from "../../components/ui";
import type { NativeNoticeRequest } from "../../components/ui/nativeNotice";

const meta = {
  title: "Components/Mobile/Native Notice",
};

export default meta;

const noop = () => {};

const makeNotice = (
  id: number,
  notice: Pick<NativeNoticeRequest, "message" | "title" | "tone">,
): NativeNoticeRequest => ({
  ...notice,
  id,
  durationMs: 60_000,
});

const downloadFailureNotice = makeNotice(1, {
  title: "Download failed",
  message: "Check your connection and try again.",
  tone: "warning",
});

export const PodcastDownloadFailure = {
  render: () => (
    <View className="gap-4">
      <SurfaceCard variant="subtle" className="gap-2">
        <Text className="text-text-primary text-base font-bold">
          Podcast download feedback
        </Text>
        <Text className="text-text-secondary text-sm leading-5">
          Recoverable download failures use the app notice instead of the
          development LogBox.
        </Text>
      </SurfaceCard>
      <View className="items-center">
        <NativeNoticeCard notice={downloadFailureNotice} onPress={noop} />
      </View>
    </View>
  ),
};

export const FeedbackTones = {
  render: () => (
    <View className="gap-3">
      <NativeNoticeCard
        notice={makeNotice(2, {
          title: "Preparing download",
          message: "The episode will be available offline shortly.",
          tone: "info",
        })}
        onPress={noop}
      />
      <NativeNoticeCard
        notice={makeNotice(3, {
          title: "Download complete",
          message: "This episode is ready for offline playback.",
          tone: "success",
        })}
        onPress={noop}
      />
      <NativeNoticeCard notice={downloadFailureNotice} onPress={noop} />
    </View>
  ),
};
