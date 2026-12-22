import { View } from "react-native";
import { useI18n } from "@noquitlingo/i18n/react";
import { ReadFailureRow } from "../../components/ui/ReadFailureRow";
import { ReviewHubLoadingState } from "../../features/review/screens/ReviewHubScreen";

export default { title: "Patterns/Mobile/Review Workspace" };

function ReviewListStates() {
  const { t } = useI18n();
  return (
    <View className="gap-4 px-4">
      <ReviewHubLoadingState />
      <ReadFailureRow
        message={t("learning:reviewHub.listLoadFailed")}
        onRetry={() => {}}
        retryAccessibilityLabel={t("learning:reviewHub.reloadList")}
      />
      <ReadFailureRow
        variant="footer"
        message={t("learning:reviewHub.moreLoadFailed")}
        onRetry={() => {}}
        retryAccessibilityLabel={t("learning:reviewHub.loadMoreAfterFailure")}
      />
    </View>
  );
}

export const LoadingAndCachedRecoveryStates = {
  render: () => <ReviewListStates />,
};

export const LoadingAndCachedRecoveryStatesDark = {
  ...LoadingAndCachedRecoveryStates,
  parameters: { theme: "dark" },
};
