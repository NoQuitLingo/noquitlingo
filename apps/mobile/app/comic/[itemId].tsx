import { useLocalSearchParams } from "expo-router";

import { FeatureRoute } from "../../src/components/FeatureRoute";
import ComicReaderScreen from "../../src/features/visual-reading/ComicReaderScreen";

export default function ComicReaderRoute() {
  const { itemId } = useLocalSearchParams<{ itemId?: string | string[] }>();
  const resolvedItemId = Array.isArray(itemId) ? itemId[0] : itemId;

  return (
    <FeatureRoute feature="comics" workflowKey={resolvedItemId}>
      <ComicReaderScreen itemId={resolvedItemId || ""} />
    </FeatureRoute>
  );
}
