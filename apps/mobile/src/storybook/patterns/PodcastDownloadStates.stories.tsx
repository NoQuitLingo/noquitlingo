// Selected production designs. All fixture actions remain local to Storybook.
import { useState } from "react";
import { FlatList, Pressable, Text, View } from "react-native";
import { Download } from "lucide-react-native";
import type { PodcastEpisode } from "@noquitlingo/api";
import { useI18n } from "@noquitlingo/i18n/react";

import { PodcastEpisodeRow } from "../../components/podcast/PodcastDetailView";
import {
  episodeActionIconSize,
  PodcastDownloadedIcon,
} from "../../features/podcast/PodcastControlIcons";
import { PodcastHomeDownloadedEpisodeRow } from "../../features/podcast/PodcastHomeSurfaces";
import {
  PodcastDownloadTaskRow,
  type PodcastDownloadTaskStatus,
} from "../../features/podcast/PodcastDownloadTaskRow";
import { useMobileTheme } from "../../theme/mobileThemeContext";

export default { title: "Patterns/Mobile/Podcast Download States" };
const noop = () => {};
const titles = [
  "How to Notice Connected Speech",
  "The Small Decisions That Make Everyday Conversations Easier",
  "Finding Your Voice in English",
  "Why We Remember Stories",
  "A Better Way to Ask Questions",
  "Making Time for Deep Work",
  "Small Talk That Feels Natural",
  "The Art of Listening",
  "Building a Daily Reading Habit",
];
const makeTasks = () =>
  titles.map((title, id) => ({
    id,
    title,
    status: (id < 6
      ? "error"
      : id === 6
        ? "downloading"
        : id === 7
          ? "paused"
          : "pending") as PodcastDownloadTaskStatus,
    progress: id < 6 ? 0.28 : id === 6 ? 0.64 : id === 7 ? 0.42 : 0,
  }));

function DownloadedEpisodesFixture() {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const [saved, setSaved] = useState([0, 2]);
  return (
    <View style={{ gap: 16 }}>
      <Text className="text-text-muted text-xs">
        P07 · Selected downloaded icon
      </Text>
      <Text className="text-text-primary text-xl font-bold">
        Clear Speech Lab
      </Text>
      <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
        <PodcastDownloadedIcon />
        <Text className="text-text-secondary text-sm">
          {t("podcast:player.download.downloaded")}
        </Text>
      </View>
      {titles.slice(0, 4).map((title, index) => {
        const isOffline = saved.includes(index);
        return (
          <PodcastEpisodeRow
            key={index}
            item={
              {
                id: 942001 + index,
                title,
                guid: `storybook-${index}`,
                audio_url: "https://example.invalid/storybook.mp3",
                published_at: "2026-09-01T10:00:00Z",
                duration_seconds: 1440,
                transcript_status: index < 2 ? "none" : "completed",
              } as PodcastEpisode
            }
            isOffline={isOffline}
            isCurrentEpisode={false}
            isCurrentEpisodePlaying={false}
            isCurrentEpisodeBuffering={false}
            onPlayEpisode={noop}
            onToggleFavorite={noop}
            onIntensiveEpisode={noop}
            onAddToPlaylist={noop}
            downloadActionOverride={{
              key: isOffline ? "remove-download" : "download",
              accessibilityLabel: t(
                isOffline
                  ? "podcast:actions.deleteNamedDownload"
                  : "podcast:actions.downloadNamed",
                { title },
              ),
              icon: isOffline ? (
                <PodcastDownloadedIcon />
              ) : (
                <Download
                  size={episodeActionIconSize}
                  color={colors.text.muted}
                />
              ),
              onPress: () =>
                setSaved((current) =>
                  current.includes(index)
                    ? current.filter((i) => i !== index)
                    : [...current, index],
                ),
            }}
          />
        );
      })}
    </View>
  );
}

function SelectedDownloadsFixture() {
  const { t } = useI18n();
  const [tasks, setTasks] = useState(makeTasks);
  return (
    <View style={{ flex: 1, gap: 6 }}>
      <Text className="text-text-muted text-xs">
        D09 + D08 retry · Selected production row
      </Text>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <Text className="text-text-primary text-xl font-bold">
          {t("podcast:tabs.downloads")}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Reset preview"
          onPress={() => setTasks(makeTasks())}
          style={{
            minHeight: 44,
            minWidth: 44,
            justifyContent: "center",
            alignItems: "flex-end",
          }}
        >
          <Text className="text-text-muted text-xs">Reset</Text>
        </Pressable>
      </View>
      <FlatList
        data={[{ id: "retained-download" }]}
        keyExtractor={(item) => item.id}
        contentContainerStyle={{ paddingBottom: 12 }}
        ListHeaderComponent={
          <View style={{ marginBottom: 16 }}>
            {tasks.some((task) => task.status === "error") ? (
              <Text
                className="text-text-muted text-xs"
                style={{ marginBottom: 8 }}
              >
                {t("podcast:downloads.failedNotSaved")}
              </Text>
            ) : null}
            {tasks.map((task) => (
              <PodcastDownloadTaskRow
                key={task.id}
                title={task.title}
                status={task.status}
                progress={task.progress}
                onRetry={() =>
                  setTasks((current) =>
                    current.map((item) =>
                      item.id === task.id
                        ? { ...item, status: "downloading", progress: 0.12 }
                        : item,
                    ),
                  )
                }
                onCancel={() =>
                  setTasks((current) =>
                    current.filter((item) => item.id !== task.id),
                  )
                }
              />
            ))}
          </View>
        }
        renderItem={() => (
          <PodcastHomeDownloadedEpisodeRow
            title="Retained downloaded episode"
            metadata="24 MB · 12 min"
            onPress={noop}
            onToggleFavorite={noop}
            onAddToPlaylist={noop}
            onOpenIntensive={noop}
            onDelete={noop}
          />
        )}
      />
    </View>
  );
}

function SingleTaskFixture({
  initialStatus,
  progress,
  errorCode,
}: {
  initialStatus: PodcastDownloadTaskStatus;
  progress: number;
  errorCode?: string;
}) {
  const [status, setStatus] = useState(initialStatus);
  const [visible, setVisible] = useState(true);
  return (
    <View
      style={[
        { gap: 12 },
        errorCode
          ? { width: "100%", maxWidth: 320, alignSelf: "center" }
          : undefined,
      ]}
    >
      {errorCode ? null : (
        <Text className="text-text-muted text-xs">
          Selected production task · {initialStatus}
        </Text>
      )}
      {visible ? (
        <PodcastDownloadTaskRow
          title={
            errorCode
              ? "The surprising science of remembering what you learn — a conversation about everyday habits and finding time to practise"
              : titles[1]
          }
          status={status}
          errorCode={errorCode}
          progress={
            status === "downloading" && initialStatus !== "downloading"
              ? 0.12
              : progress
          }
          onRetry={() => setStatus("downloading")}
          onCancel={() => setVisible(false)}
        />
      ) : (
        <Text className="text-text-muted text-xs">
          Preview cancelled · no files changed
        </Text>
      )}
      <Pressable
        accessibilityRole="button"
        onPress={() => {
          setVisible(true);
          setStatus(initialStatus);
        }}
        style={{ minHeight: 44, justifyContent: "center" }}
      >
        <Text className="text-text-muted text-xs">Reset preview</Text>
      </Pressable>
    </View>
  );
}

export const InsecureAudioLight = {
  parameters: { theme: "light", layout: "padded" },
  render: () => (
    <SingleTaskFixture
      initialStatus="error"
      progress={0}
      errorCode="insecure_audio_source"
    />
  ),
};
export const InsecureAudioDark = {
  ...InsecureAudioLight,
  parameters: { theme: "dark", layout: "padded" },
};

export const P07 = {
  name: "P07 · Selected downloaded icon",
  parameters: { theme: "light" },
  render: () => <DownloadedEpisodesFixture />,
};
export const P07Dark = { ...P07, parameters: { theme: "dark" } };
export const DownloadsLight = {
  name: "D09 + D08 retry · Downloads",
  parameters: { theme: "light" },
  render: () => <SelectedDownloadsFixture />,
};
export const DownloadsDark = {
  ...DownloadsLight,
  parameters: { theme: "dark" },
};
export const Failed = {
  parameters: { theme: "light" },
  render: () => <SingleTaskFixture initialStatus="error" progress={0.28} />,
};
export const Paused = {
  parameters: { theme: "light" },
  render: () => <SingleTaskFixture initialStatus="paused" progress={0.42} />,
};
export const Pending = {
  parameters: { theme: "light" },
  render: () => <SingleTaskFixture initialStatus="pending" progress={0} />,
};
export const Downloading = {
  parameters: { theme: "light" },
  render: () => (
    <SingleTaskFixture initialStatus="downloading" progress={0.64} />
  ),
};
