import { View } from "react-native";

import {
  AudiobookSourcesLoadingSkeleton,
  NavHomeCollectionLoadingSkeleton,
  NavHomeLoadingSkeleton,
  ReadingSourcesLoadingSkeleton,
  VisualReadingSourcesLoadingSkeleton,
} from "../../features/nav/components/NavHomeSkeleton";
import { SurfaceCard } from "../../components/ui";

const meta = {
  title: "Patterns/Mobile/Nav Home Skeletons",
};

export default meta;

export const FullHomeLoading = {
  render: () => (
    <SurfaceCard variant="default" className="p-4">
      <NavHomeLoadingSkeleton contentWidth={360} />
    </SurfaceCard>
  ),
};

export const CollectionLoading = {
  render: () => (
    <View className="gap-4">
      <SurfaceCard variant="default" className="p-4">
        <NavHomeCollectionLoadingSkeleton />
      </SurfaceCard>
      <SurfaceCard variant="subtle" className="p-4">
        <ReadingSourcesLoadingSkeleton />
      </SurfaceCard>
      <SurfaceCard variant="subtle" className="p-4">
        <AudiobookSourcesLoadingSkeleton />
      </SurfaceCard>
      <SurfaceCard variant="subtle" className="p-4">
        <VisualReadingSourcesLoadingSkeleton />
      </SurfaceCard>
    </View>
  ),
};
