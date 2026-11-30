import { useCallback } from "react";
import { useNavigationContainerRef, useRouter, type Href } from "expo-router";
import { CommonActions } from "expo-router/react-navigation";

import { mobileRoutes } from "./routes";

export function useMobileAuthRedirect() {
  const navigation = useNavigationContainerRef();
  const router = useRouter();

  return useCallback(
    (target: string) => {
      if (target !== mobileRoutes.authLogin()) {
        router.replace(target as Href);
        return true;
      }

      // Replace leaves earlier app screens available to native Back. Reset the
      // app Stack inside Expo Router's container, not the container itself.
      const root = navigation.isReady() ? navigation.getRootState() : undefined;
      const appStack = root?.routes[root.index]?.state;
      if (!appStack?.key) return false;

      navigation.dispatch({
        ...CommonActions.reset({
          index: 0,
          routes: [
            { name: "auth", state: { index: 0, routes: [{ name: "login" }] } },
          ],
        }),
        target: appStack.key,
      });
      return true;
    },
    [navigation, router],
  );
}
