import { usePathname } from "expo-router";
import { useCallback, useLayoutEffect, useSyncExternalStore } from "react";
import { useCacheAdmission } from "@lumoralingo/shared";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { mobileMMKV, mobileStorage } from "../../lib/mmkvStorage";

export type HomeSetupStep = "book" | "podcasts" | "ai-consent";
type SavedSetup = HomeSetupStep | "podcasts-with-book" | "complete";

const setupKey = (scope: string) => `lumoralingo:home-setup:v1:${scope}`;

/** Call after automatic sign-in has resolved the registered account's owner. */
export function startHomeSetup(scope: string) {
  const key = setupKey(scope);
  if (!mobileStorage.getItem(key)) mobileStorage.setItem(key, "book");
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

function savedSetupStep(saved: string | null): HomeSetupStep | null {
  if (saved === "podcasts" || saved === "podcasts-with-book") return "podcasts";
  return saved === "book" || saved === "ai-consent" ? saved : null;
}

export function useIsHomeSetupVisible() {
  const pathname = usePathname();
  const { scope } = useCacheAdmission(getMobileClientCache());
  const saved = useSavedHomeSetup(scope);
  return pathname === "/nav" && savedSetupStep(saved) !== null;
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
      if (
        current === "complete" ||
        (current === "ai-consent" && step !== "complete")
      )
        return;
      mobileStorage.setItem(key, step);
    },
    [key, scope],
  );
  const startForEmptyHome = !!scope && saved === null && isEmpty;
  const bookAdded = saved === "podcasts-with-book";
  const step = savedSetupStep(saved) ?? (startForEmptyHome ? "book" : null);

  useLayoutEffect(() => {
    if (startForEmptyHome && scope) startHomeSetup(scope);
  }, [scope, startForEmptyHome]);

  return { step, bookAdded, save };
}
