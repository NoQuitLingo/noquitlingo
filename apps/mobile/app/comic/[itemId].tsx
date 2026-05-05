import { useLocalSearchParams } from "expo-router";

import ComicReaderScreen from "../../src/features/visual-reading/ComicReaderScreen";

export default function ComicReaderRoute() {
  const { itemId } = useLocalSearchParams<{ itemId?: string | string[] }>();
  const resolvedItemId = Array.isArray(itemId) ? itemId[0] : itemId;

  return <ComicReaderScreen itemId={resolvedItemId || ""} />;
}
