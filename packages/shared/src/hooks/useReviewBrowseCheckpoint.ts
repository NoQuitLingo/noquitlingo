import { useCallback, useEffect, useMemo, useState } from "react";
import { authService } from "@lumoralingo/api";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import { getLocalDataRuntime } from "../localData/runtime";
import { localInputDigest } from "../localData/identity";
import { projectedRecord, readRecord } from "../localData/records";
import {
  reviewBrowseHref,
  type ReviewBrowseLocation,
} from "../utils/reviewWorkspaceNavigation";
import { useCacheAdmission } from "./useCacheAdmission";

export interface ReviewBrowseCheckpoint {
  scroll: number;
  sidebar: number;
  expanded: string[];
  anchor?: string;
  focus?: string;
}
function bounded(value: unknown): ReviewBrowseCheckpoint | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<ReviewBrowseCheckpoint>;
  if (
    !Number.isFinite(row.scroll) ||
    row.scroll! < 0 ||
    !Number.isFinite(row.sidebar) ||
    row.sidebar! < 0 ||
    !Array.isArray(row.expanded)
  )
    return null;
  return {
    scroll: Math.min(row.scroll!, 10_000_000),
    sidebar: Math.min(row.sidebar!, 10_000_000),
    expanded: row.expanded
      .filter((id): id is string => typeof id === "string" && id.length <= 512)
      .slice(0, 100),
    ...(typeof row.anchor === "string" && row.anchor.length <= 512
      ? { anchor: row.anchor }
      : {}),
    ...(typeof row.focus === "string" && row.focus.length <= 512
      ? { focus: row.focus }
      : {}),
  };
}
/** A bounded navigation checkpoint in the existing account store, never task evidence. */
export function useReviewBrowseCheckpoint(
  cache: ClientReadCache,
  location: ReviewBrowseLocation,
  restore = true,
) {
  const admission = useCacheAdmission(cache);
  // Density changes presentation, not the list's navigation identity.
  const href = reviewBrowseHref({ ...location, density: "context" });
  const id = useMemo(() => `review:browse:${localInputDigest(href)}`, [href]);
  const identity = JSON.stringify([id, admission.scope, admission.epoch]);
  const [state, setState] = useState<{
    identity: string;
    value: ReviewBrowseCheckpoint | null;
  } | null>(null);
  useEffect(() => {
    if (!restore) return;
    let cancelled = false;
    const current = authService.captureLocalAdmissionGuard();
    const runtime = getLocalDataRuntime(cache);
    if (!runtime) {
      setState({ identity, value: null });
      return;
    }
    const owner = runtime.getAdmission();
    void runtime
      .context()
      .then(async (context) => {
        const row = await readRecord(context, "resource-snapshots", id);
        const now = runtime.getAdmission();
        if (
          !cancelled &&
          current() &&
          !context.signal.aborted &&
          now?.scope === owner?.scope &&
          now?.epoch === owner?.epoch
        )
          setState({ identity, value: bounded(row?.value) });
      })
      .catch(() => {
        if (!cancelled && current()) setState({ identity, value: null });
      });
    return () => {
      cancelled = true;
    };
  }, [cache, id, identity, restore]);
  const save = useCallback(
    async (value: ReviewBrowseCheckpoint) => {
      const runtime = getLocalDataRuntime(cache);
      const safe = bounded(value);
      if (!runtime || !safe) return;
      const owner = runtime.getAdmission();
      const current = authService.captureLocalAdmissionGuard();
      const context = await runtime.context();
      const now = runtime.getAdmission();
      if (
        !current() ||
        now?.scope !== owner?.scope ||
        now?.epoch !== owner?.epoch ||
        context.signal.aborted
      )
        return;
      await context.commit({
        origin: "local",
        upserts: [
          projectedRecord("resource-snapshots", id, safe, {
            parent: "review:browse",
          }),
        ],
      });
    },
    [cache, id],
  );
  return {
    identity,
    loaded: !restore || state?.identity === identity,
    value: restore && state?.identity === identity ? state.value : null,
    save,
  };
}
