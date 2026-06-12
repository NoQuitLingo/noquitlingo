import { ReviewModeNavigator } from "./ReviewModeNavigator";
import { useReviewWorkspaceData } from "./useReviewWorkspaceData";
import type { ReviewModeId } from "./workspaceData";

export function ReviewWorkspaceHeader({
  activeMode,
  className = "",
  onBeforeNavigate,
}: {
  activeMode: ReviewModeId;
  className?: string;
  onBeforeNavigate?: (mode: ReviewModeId, href: string) => boolean;
}) {
  const { data } = useReviewWorkspaceData();

  return (
    <div className={className}>
      <ReviewModeNavigator
        activeMode={activeMode}
        data={data}
        onBeforeNavigate={onBeforeNavigate}
      />
    </div>
  );
}
