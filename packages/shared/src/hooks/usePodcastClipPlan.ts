import {
  podcastReviewApi,
  type PodcastClipPlanConfirmResponse,
  type PodcastClipPlanResponse,
  type PodcastReviewEvidenceInput,
} from "@noquitlingo/api";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  getPodcastClipPlanScopeKey,
  getPodcastClipPlanSnapshot,
  type PodcastClipCoverage,
} from "../utils/podcastClipPlan";

export type PodcastClipPlanSaveState = "idle" | "saving" | "saved";

export interface UsePodcastClipPlanOptions {
  learningLanguage?: PodcastReviewEvidenceInput["learning_language"] | null;
  transcriptRevision?: string | null;
  episodeId?: string | number | null;
  audioDurationSeconds?: number | null;
  enabled?: boolean;
  initialCoverage?: PodcastClipCoverage;
  getObservations?: () => PodcastReviewEvidenceInput[];
  onSaved?: (plan: PodcastClipPlanResponse) => void;
  onConfirmed?: (
    result: PodcastClipPlanConfirmResponse,
  ) => Promise<void> | void;
}

function selectedCandidates(
  plan: PodcastClipPlanResponse,
  selectedCount: number,
) {
  const manual = plan.candidates.filter((candidate) => candidate.is_manual);
  const automatic = plan.candidates.filter((candidate) => !candidate.is_manual);
  return [
    ...manual,
    ...automatic.slice(0, Math.max(0, selectedCount - manual.length)),
  ];
}

function confirmationKey(plan: PodcastClipPlanResponse) {
  return `podcast-clip:${plan.session_key}:${plan.batch_number}`;
}

export function usePodcastClipPlan({
  learningLanguage = "en",
  transcriptRevision,
  episodeId,
  audioDurationSeconds,
  enabled = true,
  initialCoverage = 1,
  getObservations,
  onSaved,
  onConfirmed,
}: UsePodcastClipPlanOptions) {
  const sessionKey = getPodcastClipPlanScopeKey(episodeId);
  const [coverage, setCoverage] =
    useState<PodcastClipCoverage>(initialCoverage);
  const [plan, setPlan] = useState<PodcastClipPlanResponse | null>(null);
  const [loading, setLoading] = useState(enabled && sessionKey != null);
  const [saveState, setSaveState] = useState<PodcastClipPlanSaveState>("idle");
  const [error, setError] = useState<unknown>(null);
  const requestIdRef = useRef(0);
  const savingRequestRef = useRef<number | null>(null);
  const recoveriesRef = useRef(new Map<number, Promise<void>>());
  const audioDurationRef = useRef(audioDurationSeconds);
  audioDurationRef.current = audioDurationSeconds;
  const identityRef = useRef<string | null>(null);
  const coverageRef = useRef<PodcastClipCoverage>(initialCoverage);
  const inFlightRef = useRef<{
    key: string;
    latestEvidenceKey?: string;
    promise: Promise<PodcastClipPlanResponse>;
  } | null>(null);
  const planRef = useRef(plan);
  planRef.current = plan;
  const onSavedRef = useRef(onSaved);
  const onConfirmedRef = useRef(onConfirmed);
  onSavedRef.current = onSaved;
  onConfirmedRef.current = onConfirmed;

  const preparePendingClips = useCallback(
    async (result: PodcastClipPlanConfirmResponse) => {
      const pendingClips = result.clips.filter(
        (clip) => clip.status !== "ready_new" && clip.status !== "scheduled",
      );
      const freshClips = pendingClips.filter(
        (clip) => !recoveriesRef.current.has(clip.id),
      );
      const pending = pendingClips.flatMap(
        (clip) => recoveriesRef.current.get(clip.id) ?? [],
      );
      if (freshClips.length) {
        const onConfirmed = onConfirmedRef.current;
        const promise = Promise.resolve().then(() =>
          onConfirmed?.({ ...result, clips: freshClips }),
        );
        for (const clip of freshClips)
          recoveriesRef.current.set(clip.id, promise);
        const clearRecovery = () => {
          for (const clip of freshClips) {
            if (recoveriesRef.current.get(clip.id) === promise)
              recoveriesRef.current.delete(clip.id);
          }
        };
        void promise.then(clearRecovery, clearRecovery);
        pending.push(promise);
      }
      await Promise.all(pending);
    },
    [],
  );

  const load = useCallback(
    async ({
      recoverPending = true,
      retainPlan = false,
    }: { recoverPending?: boolean; retainPlan?: boolean } = {}) => {
      const key = JSON.stringify([
        episodeId,
        sessionKey,
        learningLanguage,
        transcriptRevision,
      ]);
      if (
        enabled &&
        savingRequestRef.current === requestIdRef.current &&
        !retainPlan &&
        identityRef.current === key
      ) {
        return planRef.current;
      }
      const requestId = ++requestIdRef.current;
      if (
        !enabled ||
        !learningLanguage ||
        episodeId == null ||
        episodeId === "" ||
        sessionKey == null
      ) {
        identityRef.current = null;
        coverageRef.current = initialCoverage;
        setPlan(null);
        setCoverage(initialCoverage);
        setLoading(false);
        setSaveState("idle");
        setError(null);
        return null;
      }

      const identityChanged = identityRef.current !== key;
      const requestedCoverage = identityChanged
        ? initialCoverage
        : coverageRef.current;
      identityRef.current = key;
      // Keep the badge count during a refresh, but never carry it to another episode.
      if (identityChanged) {
        setPlan(null);
        coverageRef.current = initialCoverage;
        setCoverage(initialCoverage);
      }
      if (!retainPlan) {
        setSaveState("idle");
        setError(null);
      }
      setLoading(true);
      const observations = getObservations?.() ?? [];
      const latestEvidenceKey = observations.at(-1)?.evidence_key;
      let pending = inFlightRef.current;
      if (
        !pending ||
        pending.key !== key ||
        pending.latestEvidenceKey !== latestEvidenceKey
      ) {
        const promise = podcastReviewApi.createPlan(episodeId, {
          learning_language: learningLanguage,
          transcript_revision: transcriptRevision,
          session_key: sessionKey,
          coverage: requestedCoverage,
          audio_duration_seconds:
            audioDurationRef.current != null && audioDurationRef.current > 0
              ? audioDurationRef.current
              : undefined,
          observations,
        });
        pending = { key, latestEvidenceKey, promise };
        inFlightRef.current = pending;
        const clearInFlight = () => {
          if (inFlightRef.current?.promise === promise) {
            inFlightRef.current = null;
          }
        };
        void promise.then(clearInFlight, clearInFlight);
      }

      try {
        const value = await pending.promise;
        if (requestId !== requestIdRef.current) return null;
        if (
          value.learning_language !== learningLanguage ||
          (transcriptRevision != null &&
            value.transcript_revision !== transcriptRevision)
        )
          throw new Error(
            "Podcast Clip Plan no longer matches this transcript",
          );
        let resolvedPlan = value;
        if (
          recoverPending &&
          value.status === "confirmed" &&
          value.selected_count > 0
        ) {
          try {
            const selected = selectedCandidates(value, value.selected_count);
            const result = await podcastReviewApi.confirmPlan(value.id, {
              coverage: value.coverage,
              planRevision: value.revision,
              idempotencyKey: confirmationKey(value),
              selectedCandidateKeys: selected.map(
                (candidate) => candidate.candidate_key,
              ),
            });
            if (requestId !== requestIdRef.current) return null;
            // Reload only resumes unfinished audio preparation. Ready Clips are
            // already saved; replaying the completion callback reannounces them.
            await preparePendingClips(result);
            resolvedPlan = result.plan;
          } catch (recoveryError) {
            if (requestId === requestIdRef.current) setError(recoveryError);
          }
        }
        if (
          recoverPending &&
          value.status === "draft" &&
          value.pending_clips?.length
        ) {
          try {
            await preparePendingClips({
              plan: value,
              clips: value.pending_clips,
            });
          } catch (recoveryError) {
            if (requestId === requestIdRef.current) setError(recoveryError);
          }
        }
        if (requestId === requestIdRef.current) {
          setPlan(resolvedPlan);
          coverageRef.current = resolvedPlan.coverage as PodcastClipCoverage;
          setCoverage(coverageRef.current);
          setSaveState(resolvedPlan.status === "confirmed" ? "saved" : "idle");
        }
        return resolvedPlan;
      } catch (loadError) {
        if (requestId === requestIdRef.current) {
          if (!retainPlan) setPlan(null);
          setError(loadError);
        }
        return null;
      } finally {
        if (requestId === requestIdRef.current) setLoading(false);
      }
    },
    [
      enabled,
      episodeId,
      getObservations,
      learningLanguage,
      transcriptRevision,
      initialCoverage,
      preparePendingClips,
      sessionKey,
    ],
  );

  useEffect(
    () => () => {
      requestIdRef.current += 1;
    },
    [],
  );

  useEffect(() => {
    void load();
  }, [audioDurationSeconds, load]);

  const snapshot = useMemo(
    () =>
      plan
        ? getPodcastClipPlanSnapshot({
            totalCandidates: plan.candidate_count,
            manualClipCount: plan.manual_count,
            coverage,
            candidates: plan.candidates,
          })
        : null,
    [coverage, plan],
  );

  const updateCoverage = useCallback(
    (value: PodcastClipCoverage) => {
      if (savingRequestRef.current === requestIdRef.current) return;
      coverageRef.current = value;
      setCoverage(value);
      if (planRef.current?.status === "confirmed") void load();
    },
    [load],
  );

  const save = useCallback(async () => {
    if (
      loading ||
      !plan ||
      !snapshot ||
      snapshot.clipCount === 0 ||
      saveState !== "idle" ||
      savingRequestRef.current === requestIdRef.current
    ) {
      return null;
    }
    const requestId = requestIdRef.current;
    savingRequestRef.current = requestId;
    setSaveState("saving");
    setError(null);
    try {
      const selected = selectedCandidates(plan, snapshot.clipCount);
      let result: PodcastClipPlanConfirmResponse;
      try {
        result = await podcastReviewApi.confirmPlan(plan.id, {
          coverage,
          planRevision: plan.revision,
          idempotencyKey: confirmationKey(plan),
          selectedCandidateKeys: selected.map(
            (candidate) => candidate.candidate_key,
          ),
        });
      } catch (confirmationError) {
        if (requestId === requestIdRef.current) {
          setSaveState("idle");
          setError(confirmationError);
          if (
            typeof confirmationError === "object" &&
            confirmationError !== null &&
            "status" in confirmationError &&
            confirmationError.status === 409
          ) {
            await load({ retainPlan: true });
          }
        }
        return null;
      }

      // Confirmation is the durable boundary. Local media preparation may
      // pause or fail afterward, but it must not make an already-confirmed Plan
      // look unsaved or invite a second confirmation.
      if (requestId === requestIdRef.current) {
        setPlan(result.plan);
        setSaveState("saved");
        try {
          onSavedRef.current?.(result.plan);
        } catch (savedCallbackError) {
          setError(savedCallbackError);
        }
      }
      if (requestId === requestIdRef.current) {
        try {
          await preparePendingClips(result);
        } catch (materializationError) {
          if (requestId === requestIdRef.current)
            setError(materializationError);
        }
        if (requestId === requestIdRef.current) {
          // Keep the durable saved result if refreshing fails. On success the
          // next draft allows higher coverage; defer unfinished-media retries
          // until the next explicit load instead of immediately trying twice.
          await load({ recoverPending: false, retainPlan: true });
        }
      }
      return result.plan;
    } finally {
      if (savingRequestRef.current === requestId)
        savingRequestRef.current = null;
    }
  }, [coverage, load, loading, plan, preparePendingClips, saveState, snapshot]);

  return useMemo(
    () => ({
      data: { coverage, plan, snapshot, loading, saveState, error },
      actions: { setCoverage: updateCoverage, load, save },
    }),
    [
      coverage,
      plan,
      snapshot,
      loading,
      saveState,
      error,
      updateCoverage,
      load,
      save,
    ],
  );
}

export type UsePodcastClipPlanResult = ReturnType<typeof usePodcastClipPlan>;
