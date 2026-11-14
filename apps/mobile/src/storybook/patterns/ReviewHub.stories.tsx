import { View } from "react-native";
import { message as describeMessage } from "@lumoralingo/i18n";
import {
  ReviewHubFeedbackNotice,
  ReviewHubLoadingState,
} from "../../features/review/screens/ReviewHubScreen";

export default { title: "Patterns/Mobile/Review Workspace" };

export const LoadingAndCachedRecoveryStates = {
  render: () => (
    <View className="gap-4">
      <ReviewHubLoadingState />
      <ReviewHubFeedbackNotice
        message={describeMessage("learning:reviewHub.unavailableMessage")}
        tone="error"
        onRetry={() => {}}
      />
      <ReviewHubFeedbackNotice
        message={describeMessage("learning:reviewHub.podcast.partialWarning")}
        tone="warning"
        onRetry={() => {}}
      />
    </View>
  ),
};

export const LoadingAndCachedRecoveryStatesDark = {
  ...LoadingAndCachedRecoveryStates,
  parameters: { theme: "dark" },
};
