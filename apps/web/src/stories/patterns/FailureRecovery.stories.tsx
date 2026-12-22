import type { Meta, StoryObj } from "@storybook/react-vite";
import { MemoryRouter } from "react-router-dom";
import type {
  AudioPlayerActions,
  AudioPlayerErrorCode,
  AudioPlayerState,
} from "@lumoralingo/shared";

import { ApplicationRecoveryState } from "../../components/LogErrorBoundary";
import { AudioPlayerUI } from "../../components/content/renderers/AudioContentRenderer";
import OfflineRequirementState from "../../components/desktop/OfflineRequirementState";

const meta = {
  title: "Patterns/Web/Failure Recovery",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const noop = () => {};
const playerActions: AudioPlayerActions = {
  play: async () => {},
  pause: noop,
  togglePlay: noop,
  seekTo: noop,
  seekToSegment: noop,
  setPlaybackRate: noop,
  skip: noop,
  toggleSegmentLoop: noop,
  setABStart: noop,
  setABEnd: noop,
  clearABLoop: noop,
  toggleABLoop: noop,
  retry: noop,
};
const playerState: AudioPlayerState = {
  isPlaying: false,
  isLoading: false,
  currentTime: 48,
  duration: 180,
  playbackRate: 1,
  activeSegmentIndex: -1,
  progress: 26.67,
  loopMode: "off",
  loopStart: null,
  loopEnd: null,
  error: null,
};

function AudioFailure({ error }: { error: AudioPlayerErrorCode }) {
  return (
    <div className="mx-auto min-h-screen max-w-4xl bg-surface-canvas p-6">
      <AudioPlayerUI
        bundle={{
          id: "storybook-audio-recovery",
          source_type: "audiobook",
          title: "Listening practice",
          blocks: [],
        }}
        segments={[]}
        state={{ ...playerState, error }}
        actions={playerActions}
      />
    </div>
  );
}

export const UnexpectedApplicationFailure: Story = {
  render: () => <ApplicationRecoveryState onReload={noop} />,
};

export const DeviceOnlyFeatureUnavailable: Story = {
  render: () => (
    <MemoryRouter>
      <OfflineRequirementState
        title="Connect to a server to continue"
        description="This feature isn't available with device-only storage yet. Connect to NoQuitLingo Cloud or a self-hosted server to continue."
      />
    </MemoryRouter>
  ),
};

export const AudioPermissionBlocked: Story = {
  render: () => <AudioFailure error="play_blocked" />,
};

export const AudioSourceUnavailable: Story = {
  render: () => <AudioFailure error="source_unavailable" />,
};
