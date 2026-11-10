import { useEffect, useSyncExternalStore } from "react";
import {
  useGlobalSearchParams,
  usePathname,
  useRootNavigationState,
  useRouter,
} from "expo-router";
import {
  externalLookupRequestId,
  getNativeLookupRequestId,
  subscribeNativeLookup,
} from "../../../modules/standalone-lookup";
import { mobileRoutes } from "../../navigation/routes";

/** A single route owner for cold bootstrap, warm delivery and native completion. */
export function useExternalLookupRouting(ready: boolean) {
  const pending = useSyncExternalStore(
    subscribeNativeLookup,
    getNativeLookupRequestId,
    () => null,
  );
  const params = useGlobalSearchParams<{
    externalLookupId?: string | string[];
  }>();
  const routeId = externalLookupRequestId(params.externalLookupId);
  const pathname = usePathname();
  const navigation = useRootNavigationState();
  const router = useRouter();
  useEffect(() => {
    if (!ready || !navigation?.key) return;
    if (pending) {
      if (pathname !== "/dictionary" || routeId !== pending)
        router.navigate({
          pathname: "/dictionary",
          params: { externalLookupId: pending },
        });
    } else if (pathname === "/dictionary" && routeId) {
      // Also clears a restored nonce with no surviving native payload. Neither
      // an OS restore nor a React remount can reconstruct the selected text.
      if (router.canGoBack()) router.back();
      else router.replace(mobileRoutes.tabHome() as never);
    }
  }, [navigation?.key, pathname, pending, ready, routeId, router]);
  return pending !== null;
}
