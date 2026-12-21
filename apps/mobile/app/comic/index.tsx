import { FeatureRoute } from "../../src/components/FeatureRoute";
import ComicLibraryScreen from "../../src/features/visual-reading/ComicLibraryScreen";

export default function ComicLibraryRoute() {
  return (
    <FeatureRoute feature="comics" workflowKey="comic-library">
      <ComicLibraryScreen />
    </FeatureRoute>
  );
}
