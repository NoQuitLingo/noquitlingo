import type { PodcastClipPlanResponse } from "@noquitlingo/api";
import {
  getPodcastClipPlanSnapshot,
  type PodcastClipCoverage,
  type UsePodcastClipPlanResult,
} from "@noquitlingo/shared";
import { Check, RefreshCw, RotateCcw, X } from "lucide-react-native";
import { useState } from "react";
import { ScrollView, Text, View } from "react-native";

import { IconButton } from "../../components/ui/IconButton";
import { PodcastClipPlanCardView } from "../../features/player/PodcastClipPlanCard";
import { useMobileTheme } from "../../theme/mobileThemeContext";

const meta = {
  title: "Patterns/Mobile/Podcast Clip Plan",
};

export default meta;

type ClipPlanState =
  | "unavailable"
  | "loading"
  | "ready"
  | "empty"
  | "saving"
  | "saved"
  | "retained-error";

const candidates: PodcastClipPlanResponse["candidates"] = [
  "We can infer the speaker's meaning from the pause.",
  "Try listening for the words that carry the most stress.",
  "A familiar phrase may sound different in connected speech.",
  "Return to the whole sentence after practising a short clip.",
].map((transcript, index) => ({
  candidate_key: `storybook-clip-${index}`,
  start_seconds: 10 + index * 20,
  end_seconds: 18 + index * 20,
  transcript,
  previous_context: null,
  next_context: null,
  reasons: [index === 0 ? "manual_clip" : "lookup"],
  score: 100 - index * 10,
  is_manual: index === 0,
}));

function makePlan(
  coverage: PodcastClipCoverage,
  empty = false,
  saved = false,
): PodcastClipPlanResponse {
  const selectedCandidates = empty ? [] : candidates;
  const snapshot = getPodcastClipPlanSnapshot({
    totalCandidates: selectedCandidates.length,
    manualClipCount: empty ? 0 : 1,
    coverage,
  });

  return {
    id: 17,
    episode_id: 42,
    learning_language: "en",
    session_key: "podcast-episode:42",
    batch_number: 1,
    revision: 1,
    status: saved ? "confirmed" : "draft",
    coverage,
    coverage_label: ["Essential", "Balanced", "Deep", "All"][coverage],
    candidate_count: selectedCandidates.length,
    selected_count: snapshot.clipCount,
    manual_count: snapshot.manualClipCount,
    estimated_minutes: snapshot.estimatedMinutes,
    algorithm_version: "podcast-clip-plan-v2-semantic",
    candidates: selectedCandidates,
    created_at: "2026-08-29T10:00:00Z",
    confirmed_at: saved ? "2026-08-29T10:05:00Z" : null,
  };
}

function PodcastClipPlanFixture({
  initialState,
}: {
  initialState: ClipPlanState;
}) {
  const { colors } = useMobileTheme();
  const [state, setState] = useState(initialState);
  const [coverage, setCoverage] = useState<PodcastClipCoverage>(1);
  const [resetKey, setResetKey] = useState(0);
  const plan =
    state === "unavailable" || state === "loading"
      ? null
      : makePlan(coverage, state === "empty", state === "saved");
  const snapshot = plan
    ? getPodcastClipPlanSnapshot({
        totalCandidates: plan.candidate_count,
        manualClipCount: plan.manual_count,
        coverage,
      })
    : null;
  const saveState = state === "saving" || state === "saved" ? state : "idle";

  const controller: UsePodcastClipPlanResult = {
    data: {
      coverage,
      plan,
      snapshot,
      loading: state === "loading",
      saveState,
      // The production mapper supplies the same safe task-specific copy as a
      // failed request; the fixture never calls the fetching wrapper.
      error:
        state === "unavailable" || state === "retained-error"
          ? new Error()
          : null,
    },
    actions: {
      setCoverage: (value) => {
        if (plan && saveState === "idle") setCoverage(value);
      },
      load: async () => {
        setState("ready");
        return makePlan(coverage);
      },
      save: async () => {
        if (!snapshot || snapshot.clipCount === 0 || saveState !== "idle") {
          return null;
        }
        // Pending is deliberately held until a fixture control is selected.
        setState("saving");
        return null;
      },
    },
  };

  return (
    <ScrollView contentContainerStyle={{ paddingBottom: 16 }}>
      <PodcastClipPlanCardView key={resetKey} controller={controller} />
      <View className="flex-row flex-wrap items-center gap-3">
        <Text className="text-xs text-text-muted">Fixture controls</Text>
        <IconButton
          accessibilityLabel="Reset fixture"
          icon={<RotateCcw size={16} color={colors.text.primary} />}
          onPress={() => {
            setState(initialState);
            setCoverage(1);
            setResetKey((key) => key + 1);
          }}
        />
        {state === "unavailable" || state === "loading" ? (
          <IconButton
            accessibilityLabel={
              state === "unavailable" ? "Retry locally" : "Complete loading"
            }
            icon={<RefreshCw size={16} color={colors.text.primary} />}
            onPress={() => void controller.actions.load()}
          />
        ) : null}
        {state === "saving" ? (
          <>
            <IconButton
              accessibilityLabel="Complete save locally"
              icon={<Check size={16} color={colors.text.primary} />}
              onPress={() => setState("saved")}
            />
            <IconButton
              accessibilityLabel="Fail save locally"
              icon={<X size={16} color={colors.text.primary} />}
              onPress={() => setState("retained-error")}
            />
          </>
        ) : null}
      </View>
    </ScrollView>
  );
}

export const UnavailableLight = {
  render: () => <PodcastClipPlanFixture initialState="unavailable" />,
  parameters: { theme: "light" },
};

export const UnavailableDark = {
  ...UnavailableLight,
  parameters: { theme: "dark" },
};

export const LoadingLight = {
  render: () => <PodcastClipPlanFixture initialState="loading" />,
  parameters: { theme: "light" },
};

export const LoadingDark = {
  ...LoadingLight,
  parameters: { theme: "dark" },
};

export const ReadyLight = {
  render: () => <PodcastClipPlanFixture initialState="ready" />,
  parameters: { theme: "light" },
};

export const ReadyDark = {
  ...ReadyLight,
  parameters: { theme: "dark" },
};

export const ZeroClipsLight = {
  render: () => <PodcastClipPlanFixture initialState="empty" />,
  parameters: { theme: "light" },
};

export const ZeroClipsDark = {
  ...ZeroClipsLight,
  parameters: { theme: "dark" },
};

export const SavingLight = {
  render: () => <PodcastClipPlanFixture initialState="saving" />,
  parameters: { theme: "light" },
};

export const SavingDark = {
  ...SavingLight,
  parameters: { theme: "dark" },
};

export const SavedLight = {
  render: () => <PodcastClipPlanFixture initialState="saved" />,
  parameters: { theme: "light" },
};

export const SavedDark = {
  ...SavedLight,
  parameters: { theme: "dark" },
};

export const RetainedPlanErrorLight = {
  render: () => <PodcastClipPlanFixture initialState="retained-error" />,
  parameters: { theme: "light" },
};

export const RetainedPlanErrorDark = {
  ...RetainedPlanErrorLight,
  parameters: { theme: "dark" },
};
