import { useCallback } from "react";
import {
  useFocusEffect,
  useLocalSearchParams,
  useNavigation,
  useRouter,
} from "expo-router";
import { CommonActions } from "expo-router/react-navigation";
import { parseReviewBrowseLocation } from "@noquitlingo/shared";
import { mobileRoutes } from "../../src/navigation/routes";

export default function ReviewBrowseRedirect() {
  const navigation = useNavigation();
  const router = useRouter();
  const params = useLocalSearchParams();
  useFocusEffect(
    useCallback(() => {
      const filters = {
        ...parseReviewBrowseLocation(params),
        restore: params.restore === "1" ? "1" : undefined,
      };
      const stack = navigation.getState();
      if (stack.routes.some((route) => route.name === "(tabs)")) {
        router.replace(mobileRoutes.tabReview(filters) as never);
        return;
      }
      // On a cold link there is no mounted tab navigator to receive a switch.
      // Seed the same nested state as a direct link, retaining the rest of the stack.
      navigation.dispatch(
        CommonActions.reset({
          ...stack,
          routes: stack.routes.map((route, i) =>
            i === stack.index
              ? {
                  name: "(tabs)",
                  state: {
                    routes: [{ name: "index", params: filters }],
                    index: 0,
                  },
                }
              : route,
          ),
        }),
      );
    }, [navigation, params, router]),
  );
  return null;
}
