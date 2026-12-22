import { usePathname } from "expo-router";
import { useCallback, useLayoutEffect, useSyncExternalStore } from "react";
import { useCacheAdmission } from "@noquitlingo/shared";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { mobileMMKV, mobileStorage } from "../../lib/mmkvStorage";
import { mobileRoutes } from "../../navigation/routes";

export type HomeSetupStep = "intro" | "book" | "podcasts" | "ai-consent";
type SavedSetup = HomeSetupStep | "podcasts-with-book" | "complete";
const REVISIT_PREFIX = "revisit:";

const setupKey = (scope: string) => `lumoralingo:home-setup:v1:${scope}`;

/** Call only after sign-in has resolved the account's owner. */
export function startHomeSetup(scope: string) {
  const key = setupKey(scope);
  if (!mobileStorage.getItem(key)) mobileStorage.setItem(key, "intro");
}

export function hasPendingHomeIntro(scope: string | null) {
  return scope !== null && mobileStorage.getItem(setupKey(scope)) === "intro";
}

function useSavedHomeSetup(scope: string | null) {
  const key = scope ? setupKey(scope) : null;
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!key) return () => {};
      const subscription = mobileMMKV.addOnValueChangedListener((changed) => {
        if (changed === key) listener();
      });
      return () => subscription.remove();
    },
    [key],
  );
  const read = useCallback(
    () => (key ? mobileStorage.getItem(key) : null),
    [key],
  );
  return useSyncExternalStore(subscribe, read, read);
}

function readSetupProgress(saved: string | null) {
  return saved?.startsWith(REVISIT_PREFIX)
    ? saved.slice(REVISIT_PREFIX.length)
    : saved;
}

function savedSetupStep(saved: string | null): HomeSetupStep | null {
  const progress = readSetupProgress(saved);
  if (progress === "podcasts" || progress === "podcasts-with-book")
    return "podcasts";
  return progress === "intro" ||
    progress === "book" ||
    progress === "ai-consent"
    ? progress
    : null;
}

export function useIsHomeSetupVisible() {
  const pathname = usePathname();
  const { scope } = useCacheAdmission(getMobileClientCache());
  const saved = useSavedHomeSetup(scope);
  return (
    pathname === mobileRoutes.welcome() ||
    (pathname === "/nav" && savedSetupStep(saved) !== null)
  );
}

export function useHomeSetup({
  scope,
  isEmpty,
}: {
  scope: string | null;
  isEmpty: boolean;
}) {
  const saved = useSavedHomeSetup(scope);
  const key = scope ? setupKey(scope) : null;
  const save = useCallback(
    (step: SavedSetup) => {
      if (!key || getMobileClientCache().getAdmission().scope !== scope) return;
      const current = mobileStorage.getItem(key);
      // Don't let a late book upload move either setup flow back from AI consent.
      if (
        current === "complete" ||
        (readSetupProgress(current) === "ai-consent" && step !== "complete")
      )
        return;
      mobileStorage.setItem(
        key,
        current?.startsWith(REVISIT_PREFIX) && step !== "complete"
          ? REVISIT_PREFIX + step
          : step,
      );
    },
    [key, scope],
  );
  const restart = useCallback(() => {
    if (!key || getMobileClientCache().getAdmission().scope !== scope) return;
    if (mobileStorage.getItem(key) === "complete") {
      mobileStorage.setItem(key, REVISIT_PREFIX + "book");
    }
  }, [key, scope]);
  const startForEmptyHome = !!scope && saved === null && isEmpty;
  const bookAdded = readSetupProgress(saved) === "podcasts-with-book";
  const step = savedSetupStep(saved) ?? (startForEmptyHome ? "intro" : null);
  const isRevisiting = saved?.startsWith(REVISIT_PREFIX) ?? false;

  useLayoutEffect(() => {
    if (startForEmptyHome && scope) startHomeSetup(scope);
  }, [scope, startForEmptyHome]);

  return {
    step,
    bookAdded,
    save,
    restart,
    canRestart: saved === "complete",
    isRevisiting,
  };
}
