import { useState } from "react";
import type { ComponentProps } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { Activity, BarChart2, Brain, Clock, Headphones } from "lucide-react";
import { message as describeMessage } from "@noquitlingo/i18n";
import { MemoryRouter } from "react-router-dom";

import Card from "../../components/performance/cards/Card";
import { PerformanceRefreshNotice } from "../../components/performance/PerformanceReport";
import PerformanceReportSkeleton from "../../components/performance/PerformanceReportSkeleton";
import MemoryCurveChart from "../../components/performance/widgets/MemoryCurveChart";
import PodcastChannelRanking from "../../components/performance/widgets/PodcastChannelRanking";
import StudyContributionGraph from "../../components/performance/widgets/StudyContributionGraph";
import StudyTimeChart from "../../components/performance/widgets/StudyTimeChart";
import {
  HotkeyHelpModal,
  QuickJumpOverlay,
  StudyBasketPanel,
} from "../../views/player/PlayerPanels";
import PlayerToolbar from "../../views/player/PlayerToolbar";
import PracticeStepper from "../../views/practice/PracticeStepper";
import PracticeToday from "../../views/practice/PracticeToday";
import type {
  PracticeDay,
  PracticeRecommendResponse,
  PracticeRecommendation,
  PracticeSession,
  PracticeSettings,
  PracticeStep,
  PracticeTurnResponse,
} from "../../views/practice/types";
import ReviewHub, {
  ReviewWorkspaceError,
  ReviewWorkspaceLoading,
} from "../../views/ReviewHub";
import {
  ReviewQueueSurface,
  type ReviewContextData,
  type ReviewQueueCollocation,
  type ReviewQueueItem,
} from "../../views/ReviewQueueSurface";
import { StoryGrid, StorySection } from "../storybook-layout";

const meta = {
  title: "Patterns/Web/Player Review Practice Performance",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const noop = () => {};

function PlayerToolbarFixture() {
  const [focusListening, setFocusListening] = useState(true);
  const [showSessionSettings, setShowSessionSettings] = useState(false);
  const [showHotkeyHelp, setShowHotkeyHelp] = useState(false);
  const [keymapMode, setKeymapMode] = useState<"vim" | "standard">("vim");

  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-surface-canvas shadow-soft">
      <PlayerToolbar
        sourceType="podcast"
        focusListening={focusListening}
        onSetFocusListening={setFocusListening}
        subtitleOffsetLabel="+0.25s"
        subtitleOffsetStepSeconds={0.25}
        onAdjustSubtitleOffset={noop}
        onResetSubtitleOffset={noop}
        showSessionSettings={showSessionSettings}
        onToggleSessionSettings={() =>
          setShowSessionSettings((value) => !value)
        }
        showHotkeyHelp={showHotkeyHelp}
        onToggleHotkeyHelp={() => setShowHotkeyHelp((value) => !value)}
        keymapMode={keymapMode}
        onSetKeymapMode={setKeymapMode}
      />
    </div>
  );
}

const studyBasketItems: Pick<
  ComponentProps<typeof StudyBasketPanel>,
  "lookupItems" | "bookmarkedSentences" | "sortedUnclearMarks"
> = {
  lookupItems: [
    {
      key: "look-1",
      kind: "word",
      learningLanguage: "en" as const,
      canonicalText: "stumble",
      text: "stumble",
      sentence:
        "I still stumble when the speaker links words across the sentence boundary.",
      sentenceIndex: 8,
      sourceId: "storybook:podcast:episode-1",
      count: 3,
    },
    {
      key: "look-2",
      kind: "phrase",
      learningLanguage: "en" as const,
      canonicalText: "pick up on",
      text: "pick up on",
      sentence:
        "Native listeners pick up on the stress pattern before every word is clear.",
      sentenceIndex: 13,
      sourceId: "storybook:podcast:episode-1",
      count: 1,
    },
  ],
  bookmarkedSentences: [
    {
      key: "sent-1",
      sentence:
        "If you cannot catch every word, anchor yourself with the verb phrase and rebuild the meaning from there.",
      sentenceIndex: 21,
      sourceId: "storybook:podcast:episode-1",
    },
  ],
  sortedUnclearMarks: [
    {
      key: "unclear-1",
      sentence:
        "The reduced forms are small, but the rhythm gives you the clue.",
      sentenceIndex: 18,
      sourceId: "storybook:podcast:episode-1",
      markedAtTime: 183,
      startTime: 179,
      endTime: 191,
      markCount: 2,
      jumpCount: 12,
      lastMarkedAt: "2026-05-31T08:15:00Z",
      autoReplayCountUsed: 2,
    },
  ],
};

function StudyBasketFixture() {
  return (
    <div className="relative h-[620px] overflow-hidden rounded-2xl border border-border bg-surface-canvas">
      <div className="mx-auto max-w-xl p-8 text-center text-sm leading-6 text-text-secondary">
        Player content stays behind the fixed study basket drawers. The story
        pins both desktop and mobile controls so density, selection, and review
        CTA states can be inspected without loading an audio route.
      </div>
      <StudyBasketPanel
        showStudySidebarDesktop
        showStudySidebarMobile={false}
        openStudySidebarMobile={noop}
        setShowStudySidebarDesktop={noop}
        closeStudySidebarMobile={noop}
        lastJumpPosition={{ time: 172, segmentIndex: 17 }}
        returnToLastJumpPosition={noop}
        {...studyBasketItems}
        removeLookupItem={noop}
        removeBookmarkedSentence={noop}
        focusTranscriptRevealOnDemand
        revealedUnclearKeys={new Set(["unclear-1"])}
        playUnclearMark={noop}
        incrementUnclearMarkJump={noop}
        removeUnclearMark={noop}
        toggleRevealUnclearSentence={noop}
        jumpToSentence={noop}
        defaultUnclearMarkRewindSeconds={4}
        showPodcastReviewAction
        canEnqueuePodcastReview
        isEnqueueingPodcastReview={false}
        onEnqueuePodcastReview={noop}
        selectedStudyBasketItemKey="unclear:unclear-1"
        selectStudyBasketItem={noop}
        activeSegmentIndex={18}
        currentTime={185}
      />
    </div>
  );
}

export const StudyBasketDesktop: Story = {
  render: () => <StudyBasketFixture />,
};

export const PlayerControlsAndPanels: Story = {
  render: () => (
    <div className="space-y-5">
      <StorySection
        title="Player toolbar"
        description="Podcast focus/intensive mode toggle and subtitle offset controls without route or provider setup."
      >
        <PlayerToolbarFixture />
      </StorySection>
      <StorySection
        title="Study basket panel"
        description="Lookups, saved sentences, unclear marks, selected item, replay actions, and podcast review enrollment CTA."
      >
        <StudyBasketFixture />
      </StorySection>
      <StorySection title="Overlays">
        <div className="relative h-64 overflow-hidden rounded-2xl border border-border bg-surface-raised">
          <QuickJumpOverlay
            quickJumpActive
            quickJumpInput="st"
            selectedWord={null}
            quickJumpBadges={[
              {
                id: "a",
                label: "A",
                centerX: 90,
                y: 64,
                width: 18,
                isSelected: true,
                isCollocation: false,
              },
              {
                id: "b",
                label: "B",
                centerX: 230,
                y: 120,
                width: 18,
                isSelected: false,
                isCollocation: true,
              },
              {
                id: "c",
                label: "C",
                centerX: 420,
                y: 88,
                width: 18,
                isSelected: false,
                isCollocation: false,
              },
            ]}
          />
          <HotkeyHelpModal
            showHotkeyHelp
            setShowHotkeyHelp={noop}
            keymapMode="vim"
          />
        </div>
      </StorySection>
    </div>
  ),
};

const reviewFixture = {
  sentence: {
    dueCount: 18,
    items: [
      {
        id: 1,
        sentence_text:
          "I can follow the topic, but I miss the small linking words.",
        source_id: "storybook:sentence-review",
      },
    ],
  },
  reading: {
    dueCount: 3,
    totalCount: 11,
    items: [
      {
        id: 21,
        title: "How attention changes when reading slowly",
        subtitle: "Article review",
        unit_source_id: "storybook:reading:attention",
        due_at: "2026-05-31T10:00:00Z",
      },
    ],
  },
  podcast: {
    dueCount: 2,
    totalCount: 6,
    items: [
      {
        id: 31,
        title: "Fast speech and reduced forms",
        subtitle: "Podcast review",
        content_scope_id: "storybook:podcast:fast-speech",
        current_stage: 1,
        next_due_at: "2026-05-31T10:30:00Z",
      },
    ],
  },
};

const activeSentenceReviewFixture = {
  sentence: reviewFixture.sentence,
  reading: { dueCount: 0, totalCount: 4, items: [] },
  podcast: { dueCount: 0, totalCount: 2, items: [] },
};

const activeArticleReviewFixture = {
  sentence: { dueCount: 0, items: [] },
  reading: reviewFixture.reading,
  podcast: { dueCount: 0, totalCount: 2, items: [] },
};

const activePodcastReviewFixture = {
  sentence: { dueCount: 0, items: [] },
  reading: { dueCount: 0, totalCount: 4, items: [] },
  podcast: reviewFixture.podcast,
};

const emptyReviewFixture = {
  sentence: { dueCount: 0, items: [] },
  reading: { dueCount: 0, totalCount: 0, items: [] },
  podcast: { dueCount: 0, totalCount: 0, items: [] },
};

function ReviewHubStoryFrame({
  initialEntry,
  initialData,
}: {
  initialEntry: string;
  initialData: ComponentProps<typeof ReviewHub>["initialData"];
}) {
  return (
    <MemoryRouter initialEntries={[initialEntry]}>
      <ReviewHub initialData={initialData} showTopNav={false} />
    </MemoryRouter>
  );
}

export const ReviewHubStates: Story = {
  render: () => (
    <div className="grid gap-5 xl:grid-cols-2">
      <StorySection title="Active Sentence review">
        <ReviewHubStoryFrame
          initialEntry="/review?tab=sentence"
          initialData={activeSentenceReviewFixture}
        />
      </StorySection>
      <StorySection title="Active Article review">
        <ReviewHubStoryFrame
          initialEntry="/review?tab=reading"
          initialData={activeArticleReviewFixture}
        />
      </StorySection>
      <StorySection title="Active Podcast review">
        <ReviewHubStoryFrame
          initialEntry="/review?tab=podcast"
          initialData={activePodcastReviewFixture}
        />
      </StorySection>
      <StorySection title="All review queues empty">
        <ReviewHubStoryFrame
          initialEntry="/review"
          initialData={emptyReviewFixture}
        />
      </StorySection>
    </div>
  ),
};

const reviewQueueItem: ReviewQueueItem = {
  id: 901,
  source_id: "storybook:review-queue:card",
  difficulty_type: "sentence",
  sentence_text:
    "Although the proposal sounded straightforward, the team hesitated because the timeline depended on several uncertain approvals.",
  highlighted_items: ["straightforward", "hesitated", "depended on"],
  is_first_review: false,
};

const reviewQueueContext: ReviewContextData = {
  previous_sentence:
    "The manager asked everyone to compare the safest option with the fastest one.",
  target_sentence: reviewQueueItem.sentence_text,
  next_sentence:
    "By the end of the meeting, they agreed to confirm the dates before promising anything publicly.",
};

const reviewQueueCallbacks = {
  onBack: noop,
  onPlayAudio: noop,
  onToggleContext: noop,
  onRefreshQueue: noop,
  onStartRandomReview: noop,
  onWordClick: noop,
  onForgot: noop,
  onAction: noop,
  onNext: noop,
  onHelpResponse: noop,
  onRetryHelp: noop,
  onSkipHelp: noop,
};

const reviewQueueCollocations: ReviewQueueCollocation[] = [
  {
    text: "depended on",
    key_word: "depended",
    start_word_idx: 12,
    end_word_idx: 13,
    reasoning: "Common verb-preposition pairing used to show reliance.",
    difficulty: 2,
    confidence: 0.91,
  },
];

export const ReviewQueueSurfaces: Story = {
  render: () => (
    <div className="space-y-5">
      <StorySection
        title="Sentence review card"
        description="Pure ReviewQueue card surface with highlighted vocabulary, collocation styling, and rating actions. No API, TTS, WordInspector, or route providers are mounted."
      >
        <div className="h-[760px] overflow-hidden rounded-2xl border border-border bg-surface-canvas">
          <ReviewQueueSurface
            {...reviewQueueCallbacks}
            currentItem={reviewQueueItem}
            currentIndex={1}
            queueLength={7}
            showTopNavSlot={false}
            collocations={reviewQueueCollocations}
          />
        </div>
      </StorySection>

      <StorySection title="Context panel open">
        <div className="h-[760px] overflow-hidden rounded-2xl border border-border bg-surface-canvas">
          <ReviewQueueSurface
            {...reviewQueueCallbacks}
            currentItem={reviewQueueItem}
            currentIndex={1}
            queueLength={7}
            showTopNavSlot={false}
            collocations={reviewQueueCollocations}
            contextData={reviewQueueContext}
            showContext
          />
        </div>
      </StorySection>

      <StorySection title="Help panel stage with text">
        <div className="h-[820px] overflow-hidden rounded-2xl border border-border bg-surface-canvas">
          <ReviewQueueSurface
            {...reviewQueueCallbacks}
            currentItem={reviewQueueItem}
            currentIndex={1}
            queueLength={7}
            showTopNavSlot={false}
            collocations={reviewQueueCollocations}
            showHelpPanel
            selectedAction="forgot"
            helpStage={2}
            helpContent={
              "**Structure:** The main contrast is between a simple-sounding proposal and the team's hesitation.\n\nFocus on **because**: it explains the real reason the team did not agree immediately."
            }
          />
        </div>
      </StorySection>

      <StorySection title="Submitting controls and empty queue">
        <div className="grid gap-5 xl:grid-cols-2">
          <div className="h-[620px] overflow-hidden rounded-2xl border border-border bg-surface-canvas">
            <ReviewQueueSurface
              {...reviewQueueCallbacks}
              currentItem={{
                ...reviewQueueItem,
                id: 902,
                is_first_review: true,
              }}
              currentIndex={0}
              queueLength={3}
              showTopNavSlot={false}
              isSubmitting
            />
          </div>
          <div className="h-[620px] overflow-hidden rounded-2xl border border-border bg-surface-canvas">
            <ReviewQueueSurface
              {...reviewQueueCallbacks}
              currentIndex={0}
              queueLength={0}
              showTopNavSlot={false}
            />
          </div>
        </div>
      </StorySection>

      <StorySection title="Mobile action density">
        <div className="mx-auto h-[720px] max-w-[390px] overflow-hidden rounded-[2rem] border border-border bg-surface-canvas shadow-2xl">
          <ReviewQueueSurface
            {...reviewQueueCallbacks}
            currentItem={reviewQueueItem}
            currentIndex={2}
            queueLength={12}
            showTopNavSlot={false}
            collocations={reviewQueueCollocations}
          />
        </div>
      </StorySection>
    </div>
  ),
};

const now = "2026-05-31T08:30:00Z";

const makeStep = (
  id: number,
  step_type: string,
  overrides: Partial<PracticeStep>,
): PracticeStep => ({
  id,
  step_order: id,
  step_type,
  prompt: null,
  user_input: null,
  ai_response: {},
  metadata: {},
  created_at: now,
  ...overrides,
});

const recommendation: PracticeRecommendation = {
  goal: "Explain a small work decision clearly",
  why_this_task:
    "Recent practice shows you can describe events, but your reason-result links need more natural phrasing.",
  starter_prompt:
    "Tell a teammate why you changed the meeting plan. Keep it to three sentences.",
  expected_user_action: "write_short_response",
  difficulty: "core",
  feedback_style: "one priority fix plus natural version",
  next_step_policy: "continue until the learner can produce a cleaner revision",
};

const activeSession: PracticeSession = {
  id: 7001,
  learning_language: "en",
  day_id: 501,
  origin: "storybook",
  status: "active",
  title: "Workplace explanation loop",
  ai_recommended_goal: recommendation.goal,
  difficulty: "core",
  context_snapshot: {},
  summary: null,
  suggested_review_points: [],
  user_feedback: { labels: ["reason links", "workplace"] },
  started_at: now,
  completed_at: null,
  steps: [
    makeStep(1, "task", {
      prompt: recommendation.starter_prompt,
      ai_response: {
        why_this_task: recommendation.why_this_task,
        starter_prompt: recommendation.starter_prompt,
      },
    }),
    makeStep(2, "user_message", {
      user_input:
        "I changed the meeting because the report was not ready, so we can use tomorrow to check the numbers first.",
    }),
    makeStep(3, "ai_feedback", {
      ai_response: {
        positive_note: "Clear reason and next step.",
        one_priority_fix:
          "Use 'so that' when the second clause explains the purpose.",
        natural_version:
          "I moved the meeting to tomorrow so that we can check the numbers once the report is ready.",
        revision_prompt: "Try one cleaner version using 'so that'.",
      },
    }),
  ],
};

const practiceDay: PracticeDay = {
  id: 501,
  learning_language: "en",
  local_date: "2026-05-31",
  timezone: "Asia/Shanghai",
  status: "active",
  daily_summary: "Focused workplace explanation practice",
  daily_memory_summary: "Reason-result connectors were the recurring pattern.",
  session_count: 1,
  total_minutes: 9,
  sessions: [activeSession],
};

const settings: PracticeSettings = {
  user_id: "storybook-user",
  feedback_mode: "bilingual",
  difficulty_preference: "auto",
  reflection_prompt_enabled: true,
  skeleton_hints_enabled: true,
};

const activePractice: PracticeRecommendResponse = {
  day: practiceDay,
  session: activeSession,
  recommendation,
};

const fakeSubmitTurn = async (
  sessionId: number,
  payload: { message: string },
): Promise<PracticeTurnResponse> => {
  const userStep = makeStep(50, "user_message", {
    user_input: payload.message,
  });
  const assistantStep = makeStep(51, "assistant_message", {
    ai_response: {
      assistant_message:
        "Nice. For a more natural tone, connect the reason and purpose with 'so that' and keep the final clause short.",
    },
  });
  return {
    session: {
      ...activeSession,
      id: sessionId,
      steps: [...activeSession.steps, userStep, assistantStep],
    },
    assistant_step: assistantStep,
    context: {
      session_id: sessionId,
      summary: "Storybook local practice response.",
      sections: [],
    },
    turn: {
      assistant_message: String(assistantStep.ai_response.assistant_message),
      next_action: "continue",
      context_used: ["storybook-fixture"],
      loop_state: {},
      suggested_memory_candidates: [],
    },
  };
};

export const PracticeConversationStates: Story = {
  render: () => (
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_420px]">
      <StorySection
        title="PracticeToday active session"
        description="Uses an active session fixture so no recommendation request is made on mount."
      >
        <PracticeToday
          today={{ day: practiceDay, settings, active_session: activeSession }}
          activePractice={activePractice}
          onSessionStarted={noop}
          onSessionUpdated={noop}
          submitTurn={fakeSubmitTurn}
        />
      </StorySection>
      <StorySection title="PracticeStepper compact fixture">
        <PracticeStepper
          session={{
            ...activeSession,
            id: 7002,
            steps: activeSession.steps.slice(0, 2),
          }}
          recommendation={recommendation}
          onSessionUpdated={noop}
          submitTurn={fakeSubmitTurn}
        />
      </StorySection>
    </div>
  ),
};

const studyTimeData = Array.from({ length: 18 }, (_, index) => {
  const day = index + 1;
  const reading = (index % 4) * 420;
  const sentence = (index % 5) * 300;
  const podcastNormal = index % 3 === 0 ? 540 : 180;
  const podcastIntensive = index % 4 === 0 ? 360 : 60;
  const podcast = podcastNormal + podcastIntensive;
  const review = index % 2 === 0 ? 180 : 60;
  const voice = index % 6 === 0 ? 600 : 120;
  const visual = index % 7 === 0 ? 360 : 0;
  const youtube = index % 5 === 0 ? 480 : 120;
  return {
    date: `2026-05-${String(day).padStart(2, "0")}`,
    label: `May ${day}`,
    total: reading + sentence + podcast + review + voice + visual + youtube,
    reading,
    visual_reading: visual,
    youtube,
    sentence_study: sentence,
    voice,
    review,
    podcast,
    podcast_normal: podcastNormal,
    podcast_intensive: podcastIntensive,
  };
});

const contributionData = Array.from({ length: 42 }, (_, index) => {
  const date = new Date(Date.UTC(2026, 3, 20 + index));
  return {
    date: date.toISOString().slice(0, 10),
    total: ((index * 7) % 43) * 60,
    reading: ((index * 3) % 18) * 60,
    youtube: ((index * 6) % 15) * 60,
    sentence_study: ((index * 5) % 14) * 60,
    voice: ((index * 2) % 8) * 60,
    review: ((index * 4) % 9) * 60,
    podcast_normal: ((index * 4) % 12) * 60,
    podcast_intensive: ((index * 2) % 8) * 60,
    podcast: (((index * 4) % 12) + ((index * 2) % 8)) * 60,
  };
});

export const PerformanceWidgets: Story = {
  render: () => (
    <StoryGrid>
      <Card title="Study Time" icon={Clock}>
        <StudyTimeChart dailyData={studyTimeData} />
      </Card>
      <Card title="Memory Curve" icon={Brain}>
        <MemoryCurveChart
          data={{
            total_words_analyzed: 128,
            actual: [
              { day: 0, retention: 0.96 },
              { day: 1, retention: 0.82 },
              { day: 3, retention: 0.74 },
              { day: 7, retention: 0.69 },
              { day: 14, retention: 0.63 },
            ],
            ebbinghaus: [
              { day: 0, retention: 1 },
              { day: 1, retention: 0.7 },
              { day: 3, retention: 0.52 },
              { day: 7, retention: 0.42 },
              { day: 14, retention: 0.34 },
            ],
          }}
        />
      </Card>
      <Card title="Podcast Channels" icon={Headphones}>
        <PodcastChannelRanking
          channels={[
            {
              feed_id: 1,
              title: "Plain English",
              total_seconds: 8640,
              total_minutes: 144,
            },
            {
              feed_id: 2,
              title: "WorkLife English",
              total_seconds: 5520,
              total_minutes: 92,
            },
            {
              feed_id: 3,
              title: "Slow News Lab",
              total_seconds: 3180,
              total_minutes: 53,
            },
          ]}
        />
      </Card>
      <Card title="Contribution Heatmap" icon={Activity}>
        <StudyContributionGraph dailyData={contributionData} />
      </Card>
      <Card title="Empty States" icon={BarChart2}>
        <div className="space-y-5">
          <StudyTimeChart dailyData={[]} />
          <PodcastChannelRanking channels={[]} />
          <MemoryCurveChart />
        </div>
      </Card>
    </StoryGrid>
  ),
};

export const ReviewHubLoadingAndRecovery: Story = {
  render: () => (
    <div className="min-h-screen space-y-5 bg-surface-canvas p-6">
      <ReviewWorkspaceLoading />
      <ReviewWorkspaceError
        message={describeMessage("learning:reviewHub.unavailableMessage")}
        onRetry={noop}
      />
    </div>
  ),
};

export const PerformanceLoadingAndCacheNotices: Story = {
  render: () => (
    <div className="min-h-screen space-y-6 bg-surface-canvas p-6">
      <StorySection
        title="Loading analytics"
        description="The production skeleton reserves the final dashboard structure while all queries are still pending."
      >
        <PerformanceReportSkeleton />
      </StorySection>
      <StorySection
        title="Unavailable report"
        description="Recovery is for missing report data. Usable metrics stay in place silently during background refresh failures."
      >
        <PerformanceRefreshNotice showingSavedData={false} onRetry={noop} />
      </StorySection>
    </div>
  ),
};

export const StudyTimeLegendToggleStates: Story = {
  render: () => (
    <StorySection
      title="Study Time Legend Toggles"
      description="Interactive production chart state: click legend items to hide or restore each learning series."
    >
      <Card title="Study Time" icon={Clock}>
        <StudyTimeChart dailyData={studyTimeData} />
      </Card>
    </StorySection>
  ),
};
