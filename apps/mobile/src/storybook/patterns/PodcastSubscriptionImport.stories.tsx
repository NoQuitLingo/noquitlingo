import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useI18n } from "@noquitlingo/i18n/react";

import { NativeDialogRenderer } from "../../components/ui/NativeDialogRenderer";
import { NativeNoticeCard, SurfaceCard } from "../../components/ui";
import type { PresentedNativeDialogRequest } from "../../components/ui/NativeDialogRenderer.types";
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

function PartialImportFixture() {
  const [visible, setVisible] = useState(true);
  const { formatter, t } = useI18n();
  const summary = t("podcast:import.partialAlertMessage", {
    imported: formatter.formatNumber(1),
    failed: formatter.formatNumber(1),
  });
  const reason = t("podcast:import.shortIssues.notFound");
  return (
    <View className="min-h-[460px] justify-center">
      <Pressable
        accessibilityRole="button"
        className="items-center rounded-xl bg-action-primary-bg px-4 py-3"
        onPress={() => setVisible(true)}
      >
        <Text className="text-text-inverse text-sm font-bold">
          {t("podcast:actions.importSubscriptions")}
        </Text>
      </Pressable>
      <NativeDialogRenderer
        request={{
          id: 1,
          kind: "alert",
          title: t("podcast:transfer.importTitle"),
          message: `${summary}\n\nDaily Listening · ${reason}`,
          confirmLabel: t("common:actions.ok"),
          role: "default",
        }}
        visible={visible}
        onResolve={() => setVisible(false)}
      />
    </View>
  );
}

export const PartialSuccess = {
  render: () => <PartialImportFixture />,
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
