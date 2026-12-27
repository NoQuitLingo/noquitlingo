import type { Meta, StoryObj } from "@storybook/react-vite";
import { message as describeMessage } from "@noquitlingo/i18n";

import {
  AudiobookPlayerShell,
  type AudiobookTrack,
} from "../../views/audiobook/AudiobookPlayerShell";

const meta = {
  title: "Patterns/Web/Audiobook Player",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const noop = () => {};

const tracks: AudiobookTrack[] = [
  { index: 0, title: "Opening: The Signal At Dawn", start_time: 0 },
  { index: 1, title: "Chapter 1: A Slow Listening Habit", start_time: 742 },
  { index: 2, title: "Chapter 2: Shadowing Under Pressure", start_time: 1534 },
  {
    index: 3,
    title: "Chapter 3: Recall Without Translation",
    start_time: 2461,
  },
  { index: 4, title: "Epilogue: Keeping The Loop Alive", start_time: 3198 },
];

function MockAudiobookRenderer() {
  return (
    <div className="flex h-full flex-col bg-surface-canvas">
      <div className="border-b border-border-subtle bg-surface-raised/60 px-6 py-4">
        <p className="text-xs font-bold uppercase tracking-[0.24em] text-action-primary-bg">
          Casual listening
        </p>
        <h2 className="mt-2 text-2xl font-bold text-text-primary">
          Chapter 2: Shadowing Under Pressure
        </h2>
      </div>
      <div className="flex-1 overflow-y-auto px-6 py-8">
        <div className="mx-auto max-w-3xl rounded-3xl border border-border-default bg-surface-card p-6 shadow-card">
          <div className="aspect-[16/6] rounded-2xl bg-gradient-to-br from-action-primary-bg/25 via-surface-raised to-surface-canvas" />
          <div className="mt-6 h-2 overflow-hidden rounded-full bg-surface-raised">
            <div className="h-full w-2/5 rounded-full bg-action-primary-bg" />
          </div>
          <div className="mt-5 flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-text-muted">
            <span>12:48</span>
            <span>31:15</span>
          </div>
          <p className="mt-8 text-lg leading-8 text-text-secondary">
            The narrator pauses after each sentence, leaving enough space for
            the learner to repeat the phrase and notice where stress changes the
            meaning.
          </p>
        </div>
      </div>
    </div>
  );
}

export const MultitrackWithSidebar: Story = {
  render: () => (
    <AudiobookPlayerShell
      title="Listening Lab Anthology"
      tracks={tracks}
      trackCount={tracks.length}
      currentTrack={2}
      showTrackList
      isLoading={false}
      error={null}
      content={<MockAudiobookRenderer />}
      onBack={noop}
      onToggleTrackList={noop}
      onCloseTrackList={noop}
      onTrackChange={noop}
    />
  ),
};

export const MobileSidebarOpen: Story = {
  render: () => (
    <div className="mx-auto h-screen max-w-[430px] overflow-hidden border-x border-border-default bg-surface-canvas">
      <AudiobookPlayerShell
        title="Compact Audiobook Shell"
        tracks={tracks}
        trackCount={tracks.length}
        currentTrack={1}
        showTrackList
        isLoading={false}
        error={null}
        content={<MockAudiobookRenderer />}
        onBack={noop}
        onToggleTrackList={noop}
        onCloseTrackList={noop}
        onTrackChange={noop}
      />
    </div>
  ),
};

export const LoadingShell: Story = {
  render: () => (
    <AudiobookPlayerShell
      title="Loading Audiobook"
      tracks={tracks}
      trackCount={tracks.length}
      currentTrack={0}
      showTrackList={false}
      isLoading
      error={null}
      onBack={noop}
      onToggleTrackList={noop}
      onCloseTrackList={noop}
      onTrackChange={noop}
    />
  ),
};

export const ErrorShell: Story = {
  render: () => (
    <AudiobookPlayerShell
      title="Broken Audiobook"
      tracks={tracks}
      trackCount={tracks.length}
      currentTrack={0}
      showTrackList={false}
      isLoading={false}
      error={describeMessage("content:audiobook.openFailed")}
      onBack={noop}
      onRetry={noop}
      onToggleTrackList={noop}
      onCloseTrackList={noop}
      onTrackChange={noop}
    />
  ),
};

export const NoRendererShell: Story = {
  render: () => (
    <AudiobookPlayerShell
      title="Unsupported Audiobook"
      tracks={[tracks[0]]}
      trackCount={1}
      currentTrack={0}
      showTrackList={false}
      isLoading={false}
      error={null}
      content={null}
      onBack={noop}
      onToggleTrackList={noop}
      onCloseTrackList={noop}
      onTrackChange={noop}
    />
  ),
};

// A background metadata refresh failure does not interrupt the player.
export const CachedContentRefreshFailed: Story = {
  render: () => (
    <AudiobookPlayerShell
      title="Saved Audiobook"
      tracks={tracks}
      trackCount={tracks.length}
      currentTrack={2}
      showTrackList={false}
      isLoading={false}
      error={null}
      content={<MockAudiobookRenderer />}
      onBack={noop}
      onRetry={noop}
      onToggleTrackList={noop}
      onCloseTrackList={noop}
      onTrackChange={noop}
    />
  ),
};

export const CachedContentTranscriptionFailed: Story = {
  render: () => (
    <AudiobookPlayerShell
      title="Saved Audiobook"
      tracks={tracks}
      trackCount={tracks.length}
      currentTrack={2}
      showTrackList={false}
      isLoading={false}
      error={null}
      transcriptionFailed
      content={<MockAudiobookRenderer />}
      onBack={noop}
      onRetryTranscription={noop}
      onToggleTrackList={noop}
      onCloseTrackList={noop}
      onTrackChange={noop}
    />
  ),
};

export const TranscriptionRetryPending: Story = {
  render: () => (
    <AudiobookPlayerShell
      title="Saved Audiobook"
      tracks={tracks}
      trackCount={tracks.length}
      currentTrack={2}
      showTrackList={false}
      isLoading={false}
      error={null}
      transcriptionFailed
      transcriptionPending
      content={<MockAudiobookRenderer />}
      onBack={noop}
      onRetryTranscription={noop}
      onToggleTrackList={noop}
      onCloseTrackList={noop}
      onTrackChange={noop}
    />
  ),
};
