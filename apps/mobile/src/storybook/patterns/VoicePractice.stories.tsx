import { message as describeMessage } from "@lumoralingo/i18n";

import { VoicePracticeStorySurface } from "../../features/voice/components/VoicePracticeStorySurface";

const meta = {
  title: "Patterns/Mobile/VoicePractice",
};

export default meta;

export const DisconnectedEmpty = {
  render: () => <VoicePracticeStorySurface status="disconnected" />,
};

export const ReadyScenarioMode = {
  render: () => (
    <VoicePracticeStorySurface
      status="ready"
      practiceMode="scenario"
      topic="travel"
      tense="past"
    />
  ),
};

export const ListeningTranscriptBubbles = {
  render: () => (
    <VoicePracticeStorySurface
      status="listening"
      transcripts={[
        {
          id: "coach-1",
          isUser: false,
          text: "Tell me about a time when you had to explain a problem clearly.",
        },
        {
          id: "user-1",
          isUser: true,
          text: "Yesterday I called support because my train ticket did not appear in the app.",
        },
      ]}
    />
  ),
};

export const SpeakingTranscriptBubbles = {
  render: () => (
    <VoicePracticeStorySurface
      status="speaking"
      practiceMode="reading"
      readingSources={[
        {
          id: "reading-1",
          title: "Why Patient Listening Changes Conversations",
          subtitle: "Chapter 3",
          active: true,
        },
      ]}
      transcripts={[
        {
          id: "user-1",
          isUser: true,
          text: "The author says patience gives the speaker room to finish their idea.",
        },
        {
          id: "coach-1",
          isUser: false,
          text: "Good summary. Can you paraphrase that idea using the phrase make space for?",
        },
      ]}
    />
  ),
};

export const ErrorDisconnectedState = {
  render: () => (
    <VoicePracticeStorySurface
      status="disconnected"
      errorMessage={describeMessage("voice:practice.connectionError")}
    />
  ),
};
