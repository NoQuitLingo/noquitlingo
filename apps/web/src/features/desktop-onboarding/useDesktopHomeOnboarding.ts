import { useCallback, useEffect, useState } from "react";
import { getWebClientCache } from "../../lib/webClientCache";

export type DesktopOnboardingStep =
  "welcome" | "book" | "podcasts" | "permissions";
type Progress = DesktopOnboardingStep | "complete";

const progressKey = (scope: string) => `desktop-home-setup-v1:${scope}`;

export function legacyHomeSetupKey(scope: string | null) {
  if (!scope) return null;
  const [backend, profileId] = JSON.parse(scope) as [string, string];
  return `home-setup-v1:${encodeURIComponent(backend)}:${encodeURIComponent(profileId)}`;
}

function readProgress(scope: string): Progress | null {
  try {
    const saved = localStorage.getItem(progressKey(scope));
    if (
      saved === "welcome" ||
      saved === "book" ||
      saved === "podcasts" ||
      saved === "permissions" ||
      saved === "complete"
    )
      return saved;
    const legacy = legacyHomeSetupKey(scope);
    return legacy && localStorage.getItem(legacy) === "dismissed"
      ? "complete"
      : null;
  } catch {
    return null;
  }
}

function writeProgress(scope: string, progress: Progress) {
  try {
    localStorage.setItem(progressKey(scope), progress);
  } catch {
    // Keep the current visit usable if browser storage is unavailable.
  }
}

export function startDesktopOnboarding(scope: string | null) {
  if (scope && !readProgress(scope)) writeProgress(scope, "welcome");
}

export function useDesktopHomeOnboarding({
  scope,
  epoch,
  inventory,
}: {
  scope: string | null;
  epoch: number;
  inventory: "empty" | "populated" | null;
}) {
  const [memory, setMemory] = useState<{ scope: string; progress: Progress }>();
  const saved = !scope
    ? null
    : memory?.scope === scope
      ? memory.progress
      : readProgress(scope);
  const initial = inventory === "empty" ? "welcome" : "complete";
  const progress = saved ?? (scope && inventory ? initial : null);
  const save = useCallback(
    (next: Progress) => {
      const admitted = getWebClientCache().getAdmission();
      if (!scope || admitted.scope !== scope || admitted.epoch !== epoch)
        return false;
      writeProgress(scope, next);
      setMemory({ scope, progress: next });
      return true;
    },
    [scope, epoch],
  );

  useEffect(() => {
    // A populated first Home is already set up; removing its last item later
    // should not trigger a first-run tour.
    if (scope && !saved && inventory) save(initial);
  }, [scope, saved, inventory, initial, save]);

  return { step: progress === "complete" ? null : progress, save };
}
