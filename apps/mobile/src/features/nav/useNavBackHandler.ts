import { useCallback } from "react";
import { useFocusEffect } from "expo-router";
import { BackHandler } from "react-native";

type UseNavBackHandlerOptions = {
  enabled: boolean;
  onBack: () => void;
};

export function useNavBackHandler({
  enabled,
  onBack,
}: UseNavBackHandlerOptions) {
  useFocusEffect(
    useCallback(() => {
      if (!enabled) {
        return;
      }

      const subscription = BackHandler.addEventListener(
        "hardwareBackPress",
        () => {
          onBack();
          return true;
        },
      );

      return () => {
        subscription.remove();
      };
    }, [enabled, onBack]),
  );
}
