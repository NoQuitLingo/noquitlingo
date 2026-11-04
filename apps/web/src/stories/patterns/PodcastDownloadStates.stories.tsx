import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { message } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";

import { Button } from "../../components/ui";
import { PodcastDownloadedButton } from "../../components/podcast/PodcastDownloadedButton";
import { PodcastDownloadTaskRow } from "../../components/podcast/PodcastDownloadTaskRow";
import PodcastEpisodeListItem from "../../views/podcast/PodcastEpisodeListItem";

const meta = {
  title: "Patterns/Web/Podcast Download States",
  parameters: { layout: "fullscreen" },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
const noop = () => {};

function DownloadedEpisode() {
  return (
    <PodcastEpisodeListItem
      episode={{
        id: 42,
        title: "Small habits that make a lasting difference",
        image_url: "/lumoralingo-icon-bubble.svg",
        duration_seconds: 1800,
        published_at: "2026-08-24T00:00:00Z",
      }}
      isCurrentEpisode={false}
      isPlaying={false}
      isLoading={false}
      isFinished={false}
      isOffline
      position={0}
      progressPercent={0}
      isDownloading={false}
      isDownloadError={false}
      isFavorite={false}
      mobileActions={[]}
      swipedEpisodeId={null}
      onSwipedEpisodeChange={noop}
      showSwipeHint={false}
      showTranscriptActionHint={false}
      showTranscriptBadge={false}
      transcriptStatusIconKind="minus"
      transcriptBadgeMeta={{
        label: message("podcast:feed.transcript.generate"),
        className: "",
      }}
      onPlay={noop}
      onToggleFavorite={noop}
      onOpenPlaylist={noop}
      intensiveListeningButton={null}
      downloadButton={<PodcastDownloadedButton onClick={noop} />}
    />
  );
}

function DownloadTasks() {
  const { t } = useI18n();
  const [tasks, setTasks] = useState([
    {
      id: 1,
      title: "How to stay curious when life gets busy",
      status: "error" as "error" | "downloading",
      progress: 0.76,
      artworkUrl: "/lumoralingo-icon-bubble.svg",
    },
    {
      id: 2,
      title:
        "The surprising science of remembering what you learn — a conversation about everyday habits",
      status: "error" as "error" | "downloading",
      progress: 0.32,
    },
    {
      id: 3,
      title: "A little progress, every single day",
      status: "downloading" as "error" | "downloading",
      progress: 0.64,
      artworkUrl: "/lumoralingo-icon-bubble.svg",
    },
  ]);
  return (
    <div className="mx-auto max-w-4xl space-y-5 px-4 py-8 md:px-8">
      <h1 className="text-xl font-semibold text-text-primary">
        {t("podcast:tabs.downloads")}
      </h1>
      <div>
        {tasks.some((task) => task.status === "error") && (
          <p className="mb-2 text-xs leading-relaxed text-text-muted">
            {t("podcast:downloads.failedNotSaved")}
          </p>
        )}
        {tasks.map((task) => (
          <PodcastDownloadTaskRow
            key={task.id}
            {...task}
            onRetry={() =>
              setTasks((current) =>
                current.map((item) =>
                  item.id === task.id
                    ? { ...item, status: "downloading", progress: 0 }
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
      </div>
      <DownloadedEpisode />
    </div>
  );
}

function InsecureAudioFixture() {
  const { t } = useI18n();
  const [visible, setVisible] = useState(true);
  return (
    <div className="mx-auto w-full max-w-80 space-y-4 px-4 py-8">
      <h1 className="text-xl font-semibold text-text-primary">
        {t("podcast:tabs.downloads")}
      </h1>
      {visible ? (
        <PodcastDownloadTaskRow
          title="The surprising science of remembering what you learn — a conversation about everyday habits and finding time to practise"
          status="error"
          errorCode="insecure_audio_source"
          retryable={false}
          progress={0}
          onRetry={noop}
          onCancel={() => setVisible(false)}
        />
      ) : null}
      <Button variant="secondary" size="sm" onClick={() => setVisible(true)}>
        Reset preview
      </Button>
    </div>
  );
}

export const InsecureAudioLight: Story = {
  parameters: { theme: "light" },
  render: () => <InsecureAudioFixture />,
};
export const InsecureAudioDark: Story = {
  ...InsecureAudioLight,
  parameters: { theme: "dark" },
};

export const DownloadedLight: Story = {
  parameters: { theme: "light" },
  render: () => (
    <div className="mx-auto max-w-4xl px-4 py-8">
      <DownloadedEpisode />
    </div>
  ),
};
export const DownloadedDark: Story = {
  ...DownloadedLight,
  parameters: { theme: "dark" },
};
export const CompactTasksLight: Story = {
  parameters: { theme: "light" },
  render: () => <DownloadTasks />,
};
export const CompactTasksDark: Story = {
  ...CompactTasksLight,
  parameters: { theme: "dark" },
};
