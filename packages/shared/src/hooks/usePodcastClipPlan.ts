import {
  podcastReviewApi,
  type PodcastClipPlanConfirmResponse,
  type PodcastClipPlanResponse,
} from "@lumoralingo/api";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  getPodcastClipPlanScopeKey,
  getPodcastClipPlanSnapshot,
  type PodcastClipCoverage,
} from "../utils/podcastClipPlan";

export type PodcastClipPlanSaveState = "idle" | "saving" | "saved";

export interface UsePodcastClipPlanOptions {
  episodeId?: string | number | null;
  audioDurationSeconds?: number | null;
  enabled?: boolean;
  initialCoverage?: PodcastClipCoverage;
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
  episodeId,
  audioDurationSeconds,
  enabled = true,
  initialCoverage = 1,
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
  const savingRef = useRef(false);
  const identityRef = useRef<string | null>(null);
  const coverageRef = useRef<PodcastClipCoverage>(initialCoverage);
  const inFlightRef = useRef<{
    key: string;
    promise: Promise<PodcastClipPlanResponse>;
  } | null>(null);
  const onSavedRef = useRef(onSaved);
  const onConfirmedRef = useRef(onConfirmed);
  onSavedRef.current = onSaved;
  onConfirmedRef.current = onConfirmed;

  const load = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    if (
      !enabled ||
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

    const key = `${episodeId}:${sessionKey}`;
    const identityChanged = identityRef.current !== key;
    const requestedCoverage = identityChanged
      ? initialCoverage
      : coverageRef.current;
    identityRef.current = key;
    if (identityChanged) {
      coverageRef.current = initialCoverage;
      setCoverage(initialCoverage);
    }
    setPlan(null);
    setLoading(true);
    setSaveState("idle");
    setError(null);
    let pending = inFlightRef.current;
    if (!pending || pending.key !== key) {
      const promise = podcastReviewApi.createPlan(episodeId, {
        session_key: sessionKey,
        coverage: requestedCoverage,
        audio_duration_seconds:
          audioDurationSeconds != null && audioDurationSeconds > 0
            ? audioDurationSeconds
            : undefined,
        observations: [],
      });
      pending = { key, promise };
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
      let resolvedPlan = value;
      if (value.status === "confirmed" && value.selected_count > 0) {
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
          if (
            result.clips.some(
              (clip) =>
                clip.status !== "ready_new" && clip.status !== "scheduled",
            )
          ) {
            await onConfirmedRef.current?.(result);
          }
          resolvedPlan = result.plan;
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
      if (requestId === requestIdRef.current) setError(loadError);
      return null;
    } finally {
      if (requestId === requestIdRef.current) setLoading(false);
    }
  }, [audioDurationSeconds, enabled, episodeId, initialCoverage, sessionKey]);

  useEffect(() => {
    void load();
    return () => {
      requestIdRef.current += 1;
    };
  }, [load]);

  const snapshot = useMemo(
    () =>
      plan
        ? getPodcastClipPlanSnapshot({
            totalCandidates: plan.candidate_count,
            manualClipCount: plan.manual_count,
            coverage,
          })
        : null,
    [coverage, plan],
  );

  const updateCoverage = useCallback((value: PodcastClipCoverage) => {
    coverageRef.current = value;
    setCoverage(value);
  }, []);

  const save = useCallback(async () => {
    if (
      !plan ||
      !snapshot ||
      snapshot.clipCount === 0 ||
      saveState !== "idle" ||
      savingRef.current
    ) {
      return null;
    }
    const requestId = requestIdRef.current;
    savingRef.current = true;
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
      try {
        await onConfirmedRef.current?.(result);
      } catch (materializationError) {
        if (requestId === requestIdRef.current) setError(materializationError);
      }
      return result.plan;
    } finally {
      savingRef.current = false;
    }
  }, [coverage, plan, saveState, snapshot]);

  return {
    data: {
      coverage,
      plan,
      snapshot,
      loading,
      saveState,
      error,
    },
    actions: {
      setCoverage: updateCoverage,
      load,
      save,
    },
  };
}

export type UsePodcastClipPlanResult = ReturnType<typeof usePodcastClipPlan>;
