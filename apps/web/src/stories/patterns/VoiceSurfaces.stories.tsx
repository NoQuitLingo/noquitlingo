import { createRef } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { message as describeMessage } from "@lumoralingo/i18n";

import {
  ConversationLoopSurface,
  type ConversationLoopLog,
  type ConversationLoopStatus,
  type ConversationLoopSurfaceState,
} from "../../components/VoiceLab/ConversationLoopSurface";
import {
  TTSPanelSurface,
  type TTSPanelSurfaceState,
} from "../../components/VoiceLab/TTSPanelSurface";

const meta = {
  title: "Patterns/Web/Voice Surfaces",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const noop = () => {};
const audioRef = createRef<HTMLAudioElement>();
const generatedAudioUrl =
  "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";

function TTSFixture({ state }: { state: TTSPanelSurfaceState }) {
  return (
    <div className="min-h-screen bg-surface-canvas p-6">
      <TTSPanelSurface
        actions={{
          changeText: noop,
          generate: noop,
          replay: noop,
        }}
        audioRef={audioRef}
        downloadName="storybook-speech.wav"
        state={state}
        text="Clear speech depends on rhythm, reductions, and the listener's ability to anticipate meaning from context."
        textId="storybook-tts-input"
      />
    </div>
  );
}

const fixtureTime = Date.UTC(2026, 0, 1, 10, 14, 2);
const conversationLogs: Record<
  Exclude<ConversationLoopStatus, "idle">,
  ConversationLoopLog[]
> = {
  recording: [
    {
      time: fixtureTime,
      message: describeMessage("voice:lab.loopWeb.logs.recordingStarted"),
      type: "info",
    },
  ],
  transcribing: [
    {
      time: fixtureTime,
      message: describeMessage("voice:lab.loopWeb.logs.recordingStarted"),
      type: "info",
    },
    {
      time: fixtureTime + 6000,
      message: describeMessage("voice:lab.loopWeb.logs.transcribing"),
      type: "process",
    },
  ],
  thinking: [
    {
      time: fixtureTime + 6000,
      message: describeMessage("voice:lab.loopWeb.logs.transcriptionReady"),
      type: "success",
    },
    {
      time: fixtureTime + 7000,
      message: describeMessage("voice:lab.loopWeb.logs.preparingResponse"),
      type: "process",
    },
  ],
  synthesizing: [
    {
      time: fixtureTime + 7000,
      message: describeMessage("voice:lab.loopWeb.logs.responseReady"),
      type: "success",
    },
    {
      time: fixtureTime + 8000,
      message: describeMessage("voice:lab.loopWeb.logs.generatingAudio"),
      type: "process",
    },
  ],
  playing: [
    {
      time: fixtureTime + 7000,
      message: describeMessage("voice:lab.loopWeb.logs.responseReady"),
      type: "success",
    },
    {
      time: fixtureTime + 10000,
      message: describeMessage("voice:lab.loopWeb.logs.playingResponse"),
      type: "info",
    },
  ],
  error: [
    {
      time: fixtureTime + 6000,
      message: describeMessage("voice:lab.failure.conversationRun"),
      type: "error",
    },
  ],
};

const transcript =
  "How can I follow fast speech without translating every word?";
const response =
  "Listen for stressed content words first, then use context to recover the reduced words.";

function ConversationFixture({ status }: { status: ConversationLoopStatus }) {
  const isRecording = status === "recording";
  const isProcessing =
    status === "transcribing" ||
    status === "thinking" ||
    status === "synthesizing" ||
    status === "playing";
  const state: ConversationLoopSurfaceState = {
    isProcessing,
    isRecording,
    logs: status === "idle" ? [] : conversationLogs[status],
    response: status === "synthesizing" || status === "playing" ? response : "",
    status,
    sttProvider: "deepgram",
    transcript:
      status === "thinking" || status === "synthesizing" || status === "playing"
        ? transcript
        : "",
  };

  return (
    <div className="min-h-screen bg-surface-canvas p-6">
      <ConversationLoopSurface
        actions={{
          changeSttProvider: noop,
          toggleRecording: noop,
        }}
        audioPlayerRef={audioRef}
        state={state}
      />
    </div>
  );
}

export const TTSIdle: Story = {
  render: () => <TTSFixture state={{ phase: "idle" }} />,
};

export const TTSGenerating: Story = {
  render: () => <TTSFixture state={{ phase: "generating" }} />,
};

export const TTSGeneratedOutput: Story = {
  render: () => (
    <TTSFixture state={{ phase: "ready", audioUrl: generatedAudioUrl }} />
  ),
};

export const ConversationIdle: Story = {
  render: () => <ConversationFixture status="idle" />,
};

export const ConversationRecording: Story = {
  render: () => <ConversationFixture status="recording" />,
};

export const ConversationTranscribing: Story = {
  render: () => <ConversationFixture status="transcribing" />,
};

export const ConversationThinking: Story = {
  render: () => <ConversationFixture status="thinking" />,
};

export const ConversationSynthesizing: Story = {
  render: () => <ConversationFixture status="synthesizing" />,
};

export const ConversationPlaying: Story = {
  render: () => <ConversationFixture status="playing" />,
};

export const ConversationError: Story = {
  render: () => <ConversationFixture status="error" />,
};
