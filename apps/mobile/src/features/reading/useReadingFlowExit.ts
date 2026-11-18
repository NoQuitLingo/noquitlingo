import { useCallback } from "react";
import { useNavigation, useRouter } from "expo-router";
import { mobileRoutes } from "../../navigation/routes";

/** Leave the Reading stack, not just its currently open chapter. */
export function useReadingFlowExit() {
  const rootNavigation = useNavigation("/");
  const router = useRouter();

  return useCallback(() => {
    if (rootNavigation.canGoBack()) {
      rootNavigation.goBack();
      return;
    }
    router.replace(mobileRoutes.tabLibrary() as never);
  }, [rootNavigation, router]);
}
