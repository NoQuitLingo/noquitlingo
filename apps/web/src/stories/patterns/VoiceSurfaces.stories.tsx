import type { Meta, StoryObj } from "@storybook/react-vite";
import { Mic, Radio, Sparkles, TriangleAlert } from "lucide-react";

import { ScaffoldPanel } from "../../components/voice/ScaffoldPanel";
import { StoryGrid, StorySection } from "../storybook-layout";

const meta = {
  title: "Patterns/Web/Voice Surfaces",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const noop = () => {};

function VoiceStateCard({
  title,
  detail,
  icon: Icon,
  tone,
}: {
  title: string;
  detail: string;
  icon: typeof Mic;
  tone: "idle" | "active" | "error";
}) {
  const toneClass =
    tone === "active"
      ? "border-action-info-bg/40 bg-action-info-bg/10 text-action-info-bg"
      : tone === "error"
        ? "border-status-error-fg/40 bg-status-error-fg/10 text-status-error-fg"
        : "border-border bg-surface-card text-text-secondary";

  return (
    <div className={`rounded-2xl border p-5 ${toneClass}`}>
      <div className="flex items-center gap-3">
        <Icon className="h-5 w-5" />
        <h3 className="font-serif text-lg font-bold text-text-primary">{title}</h3>
      </div>
      <p className="mt-3 text-sm leading-6 text-text-secondary">{detail}</p>
    </div>
  );
}

export const ScaffoldStates: Story = {
  render: () => (
    <div className="min-h-screen bg-surface-canvas p-6">
      <StorySection
        title="Voice scaffold panel"
        description="Definition and translation assistance without MediaRecorder or TTS dependencies."
      >
        <StoryGrid>
          <div className="rounded-2xl border border-border bg-surface-raised p-5">
            <h3 className="text-sm font-semibold text-text-primary">Hidden assistance</h3>
            <ScaffoldPanel
              definition="To respond thoughtfully after listening to the full prompt."
              showDefinition={false}
              showTranslation={false}
              translation="认真听完整个提示后再作答。"
              onToggleDefinition={noop}
              onToggleTranslation={noop}
            />
          </div>
          <div className="rounded-2xl border border-border bg-surface-raised p-5">
            <h3 className="text-sm font-semibold text-text-primary">Definition visible</h3>
            <ScaffoldPanel
              definition="A concise cue that helps the learner produce a complete spoken response."
              showDefinition
              showTranslation={false}
              translation="帮助学习者说出完整回答的简短提示。"
              onToggleDefinition={noop}
              onToggleTranslation={noop}
            />
          </div>
          <div className="rounded-2xl border border-border bg-surface-raised p-5">
            <h3 className="text-sm font-semibold text-text-primary">Long bilingual support</h3>
            <ScaffoldPanel
              definition="A longer definition that checks wrapping, spacing, and the way the panel behaves when learners need a more detailed clue before recording."
              showDefinition
              showTranslation
              translation="这是一段更长的中文提示，用来确认窄屏状态下文本换行、按钮状态和辅助信息区域不会挤压录音界面。"
              onToggleDefinition={noop}
              onToggleTranslation={noop}
            />
          </div>
        </StoryGrid>
      </StorySection>
    </div>
  ),
};

export const VoiceLoopStates: Story = {
  render: () => (
    <div className="min-h-screen bg-surface-canvas p-6">
      <StorySection title="Voice loop states">
        <StoryGrid>
          <VoiceStateCard
            icon={Mic}
            title="Ready to record"
            detail="The learner has a prompt and can start speaking."
            tone="idle"
          />
          <VoiceStateCard
            icon={Radio}
            title="Listening"
            detail="Recording is active and the UI needs a clear live state without layout shift."
            tone="active"
          />
          <VoiceStateCard
            icon={Sparkles}
            title="Thinking"
            detail="The answer has been submitted and the coach response is being generated."
            tone="active"
          />
          <VoiceStateCard
            icon={TriangleAlert}
            title="Recording unavailable"
            detail="Microphone permission or browser capture failed."
            tone="error"
          />
        </StoryGrid>
      </StorySection>
    </div>
  ),
};
