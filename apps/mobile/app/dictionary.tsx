import { useCallback, useEffect, useMemo, useRef } from "react";
import { Platform } from "react-native";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useReducedMotion } from "react-native-reanimated";
import { StandaloneLookupScreen } from "../src/features/dictionary/StandaloneLookupScreen";
import { mobileRoutes } from "../src/navigation/routes";
import { useMobileTheme } from "../src/theme/mobileThemeContext";
import {
  completeNativeLookup,
  externalLookupRequestId,
  getNativeLookupRequestId,
  isNativeLookupCurrent,
  readNativeLookup,
} from "../modules/standalone-lookup";

export default function DictionaryScreen() {
  const router = useRouter();
  const { colorScheme } = useMobileTheme();
  const reducedMotion = useReducedMotion();
  const params = useLocalSearchParams<{
    externalLookupId?: string | string[];
  }>();
  const id = externalLookupRequestId(params.externalLookupId);
  const latestId = useRef(id);
  latestId.current = id;
  const alive = useRef(false);
  const closing = useRef(false);
  useEffect(() => {
    alive.current = true;
    closing.current = false;
    return () => {
      alive.current = false;
      // Effect replay is not a native close. A genuinely retired/replaced route
      // cannot regain this ID; defer until that ownership is distinguishable.
      void Promise.resolve().then(() => {
        if (id && !(alive.current && latestId.current === id))
          return completeNativeLookup(id, false).catch(() => {});
      });
    };
  }, [id]);
  const entry = useMemo(
    () =>
      id
        ? {
            id,
            read: () => readNativeLookup(id),
            isCurrent: () => isNativeLookupCurrent(id),
          }
        : undefined,
    [id],
  );
  const close = useCallback(() => {
    // Home entry has no native source task to finish or promise to await.
    if (!id) {
      if (router.canGoBack()) router.back();
      else router.replace(mobileRoutes.tabHome() as never);
      return;
    }
    if (closing.current) return;
    closing.current = true;
    const fallback = () => {
      if (!alive.current || latestId.current !== id) return;
      const pending = getNativeLookupRequestId();
      if (pending && pending !== id) return;
      if (router.canGoBack()) router.back();
      else router.replace(mobileRoutes.tabHome() as never);
    };
    void (async () => {
      // Native task return precedes route cleanup. The root owner observes
      // completion and removes this route exactly once, including Android Back.
      if (!(await completeNativeLookup(id, true))) fallback();
    })()
      .catch(fallback)
      .finally(() => {
        if (alive.current && latestId.current === id) closing.current = false;
      });
  }, [id, router]);
  return (
    <>
      <Stack.Screen
        options={{
          animation: reducedMotion ? "fade" : "default",
          // Android's native stack overrides the root StatusBar. On iOS, keep
          // the root Expo StatusBar as owner to match the native Info.plist.
          statusBarStyle:
            Platform.OS === "android"
              ? colorScheme === "dark"
                ? "light"
                : "dark"
              : undefined,
        }}
      />
      <StandaloneLookupScreen
        key={id ?? "home"}
        onClose={close}
        externalEntry={entry}
      />
    </>
  );
}
