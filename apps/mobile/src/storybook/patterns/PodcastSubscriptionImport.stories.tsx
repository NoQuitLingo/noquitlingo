import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useI18n } from "@lumoralingo/i18n/react";

import { NativeDialogRenderer } from "../../components/ui/NativeDialogRenderer";
import { NativeNoticeCard, SurfaceCard } from "../../components/ui";
import type { PresentedNativeDialogRequest } from "../../components/ui/NativeDialogRenderer.types";
import { PodcastImportReportSurface } from "../../features/podcast/PodcastImportReportSurface";
import {
  PODCAST_SUBSCRIPTION_IMPORT_FAILED_FEEDBACK,
  PODCAST_SUBSCRIPTION_REFRESH_AFTER_IMPORT_NOTICE,
} from "../../features/podcast/podcastSubscriptionImportFlow";

const meta = {
  title: "Patterns/Mobile/Podcast Subscription Import",
};

export default meta;

const noop = () => {};

function FatalImportFixture() {
  const [visible, setVisible] = useState(true);
  const { formatMessage, t } = useI18n();
  const fatalImportRequest: PresentedNativeDialogRequest = {
    id: 1,
    kind: "alert",
    title: formatMessage(
      PODCAST_SUBSCRIPTION_IMPORT_FAILED_FEEDBACK.titleDescriptor,
    ),
    message: formatMessage(
      PODCAST_SUBSCRIPTION_IMPORT_FAILED_FEEDBACK.messageDescriptor,
    ),
    confirmLabel: t("common:actions.ok"),
    role: "default",
  };

  return (
    <View className="min-h-[460px] justify-center gap-4">
      <SurfaceCard variant="subtle" className="gap-2">
        <Text className="text-text-primary text-base font-bold">
          Import recovery
        </Text>
        <Text className="text-text-secondary text-sm leading-5">
          The existing podcast library remains unchanged when an import fails.
        </Text>
      </SurfaceCard>
      <Pressable
        accessibilityRole="button"
        className="items-center rounded-xl bg-action-primary-bg px-4 py-3"
        onPress={() => setVisible(true)}
      >
        <Text className="text-text-inverse text-sm font-bold">
          Show import failure
        </Text>
      </Pressable>
      <NativeDialogRenderer
        request={fatalImportRequest}
        visible={visible}
        onResolve={() => setVisible(false)}
      />
    </View>
  );
}

export const PartialSuccess = {
  render: () => (
    <View className="h-[620px] overflow-hidden rounded-3xl">
      <PodcastImportReportSurface
        onClose={noop}
        report={{
          imported: 8,
          skipped: 2,
          failed: 2,
          total: 12,
          errors: [
            {
              title: "https://user:secret@private.example/feed.xml",
              rss_url:
                "https://user:secret@language.example:8443/private/feed.xml?token=hidden",
              error: "Network request failed while resolving a private path",
            },
            {
              title: "Daily Listening",
              rss_url: "https://listen.example.com/show/feed.xml",
              error: "Malformed XML near a provider payload",
            },
          ],
        }}
      />
    </View>
  ),
};

export const FatalFailure = {
  render: () => <FatalImportFixture />,
};

export const RefreshNeededAfterImport = {
  render: () => (
    <View className="gap-4">
      <SurfaceCard variant="subtle" className="gap-2">
        <Text className="text-text-primary text-base font-bold">
          Import completed
        </Text>
        <Text className="text-text-secondary text-sm leading-5">
          Imported subscriptions are kept even when the library refresh needs
          another attempt.
        </Text>
      </SurfaceCard>
      <NativeNoticeCard
        notice={{
          id: 2,
          ...PODCAST_SUBSCRIPTION_REFRESH_AFTER_IMPORT_NOTICE,
        }}
        onPress={noop}
      />
    </View>
  ),
};
