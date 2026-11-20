import { useCallback, useEffect, useSyncExternalStore } from "react";
import { mobileMMKV, mobileStorage } from "../../lib/mmkvStorage";

export type HomeSetupStep = "book" | "podcasts";
type SavedSetup = HomeSetupStep | "podcasts-with-book" | "complete";

const setupKey = (scope: string) => `lumoralingo:home-setup:v1:${scope}`;

/** Call after automatic sign-in has resolved the registered account's owner. */
export function startHomeSetup(scope: string) {
  const key = setupKey(scope);
  if (!mobileStorage.getItem(key)) mobileStorage.setItem(key, "book");
}

export function useHomeSetup({
  scope,
  isEmpty,
}: {
  scope: string | null;
  isEmpty: boolean;
}) {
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
  const saved = useSyncExternalStore(subscribe, read, read);
  const save = useCallback(
    (step: SavedSetup) => {
      if (key && mobileStorage.getItem(key) !== "complete") {
        mobileStorage.setItem(key, step);
      }
    },
    [key],
  );
  const startForEmptyHome = !!scope && saved === null && isEmpty;
  const bookAdded = saved === "podcasts-with-book";
  const step: HomeSetupStep | null =
    saved === "podcasts" || bookAdded
      ? "podcasts"
      : saved === "book" || startForEmptyHome
        ? "book"
        : null;

  useEffect(() => {
    if (startForEmptyHome && scope) startHomeSetup(scope);
  }, [scope, startForEmptyHome]);

  return { step, bookAdded, save };
}
