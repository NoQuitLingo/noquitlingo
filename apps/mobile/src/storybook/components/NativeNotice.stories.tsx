import { useState } from "react";
import { Text, View } from "react-native";
import { Download, RefreshCw } from "lucide-react-native";

import { IconButton } from "../../components/ui/IconButton";
import { NativeNoticeCard } from "../../components/ui/NativeNoticeHost";
import type { NativeNoticeRequest } from "../../components/ui/nativeNotice";
import { useMobileTheme } from "../../theme/mobileThemeContext";

const meta = {
  title: "Components/Mobile/Native Notice",
  parameters: { layout: "padded" },
};

export default meta;

const makeNotice = (
  id: number,
  notice: Pick<NativeNoticeRequest, "message" | "title" | "tone">,
): NativeNoticeRequest => ({
  ...notice,
  id,
  // The presentational card has no timer; the production host owns expiry.
  durationMs: 4500,
});

const downloadFailureNotice = makeNotice(1, {
  title: "Download failed",
  message: "Check your connection and try again.",
  tone: "warning",
});

const downloadPreparingNotice = makeNotice(2, {
  title: "Preparing download",
  message: "The episode will be available offline shortly.",
  tone: "info",
});

const downloadCompleteNotice = makeNotice(3, {
  title: "Download complete",
  message: "This episode is ready for offline playback.",
  tone: "success",
});

const compactSuccessNotice = makeNotice(4, {
  message: "Added to playlist",
  tone: "success",
});

function NoticeReviewSurface({
  initialNotice,
  retryDownload = false,
}: {
  initialNotice: NativeNoticeRequest;
  retryDownload?: boolean;
}) {
  const { colors } = useMobileTheme();
  const [notice, setNotice] = useState(initialNotice);
  const [visible, setVisible] = useState(true);

  return (
    <View className="gap-3">
      {visible ? (
        <NativeNoticeCard notice={notice} onPress={() => setVisible(false)} />
      ) : (
        <Text className="text-text-secondary text-sm">Notice dismissed.</Text>
      )}
      <View className="flex-row flex-wrap items-center gap-2">
        <IconButton
          accessibilityLabel="Replay notice"
          icon={<RefreshCw size={16} color={colors.text.primary} />}
          onPress={() => {
            setNotice(initialNotice);
            setVisible(true);
          }}
        />
        <Text className="text-text-secondary text-sm">Replay notice</Text>
        {retryDownload && notice.tone === "warning" ? (
          <>
            <IconButton
              accessibilityLabel="Try download again"
              icon={<Download size={16} color={colors.text.primary} />}
              onPress={() => {
                setNotice(downloadCompleteNotice);
                setVisible(true);
              }}
            />
            <Text className="text-text-secondary text-sm">Try again</Text>
          </>
        ) : null}
      </View>
    </View>
  );
}

export const PodcastDownloadFailure = {
  parameters: { theme: "light" },
  render: () => (
    <NoticeReviewSurface initialNotice={downloadFailureNotice} retryDownload />
  ),
};

export const PodcastDownloadFailureDark = {
  ...PodcastDownloadFailure,
  parameters: { theme: "dark" },
};

export const DownloadPreparingLight = {
  parameters: { theme: "light" },
  render: () => <NoticeReviewSurface initialNotice={downloadPreparingNotice} />,
};

export const DownloadPreparingDark = {
  ...DownloadPreparingLight,
  parameters: { theme: "dark" },
};

export const DownloadCompleteLight = {
  parameters: { theme: "light" },
  render: () => <NoticeReviewSurface initialNotice={downloadCompleteNotice} />,
};

export const DownloadCompleteDark = {
  ...DownloadCompleteLight,
  parameters: { theme: "dark" },
};

export const CompactSuccessLight = {
  parameters: { theme: "light" },
  render: () => <NoticeReviewSurface initialNotice={compactSuccessNotice} />,
};

export const CompactSuccessDark = {
  ...CompactSuccessLight,
  parameters: { theme: "dark" },
};

export const FeedbackTones = {
  parameters: { theme: "light" },
  render: () => (
    <View className="gap-6">
      <NoticeReviewSurface initialNotice={downloadPreparingNotice} />
      <NoticeReviewSurface initialNotice={downloadCompleteNotice} />
      <NoticeReviewSurface
        initialNotice={downloadFailureNotice}
        retryDownload
      />
    </View>
  ),
};

export const FeedbackTonesDark = {
  ...FeedbackTones,
  parameters: { theme: "dark" },
};
