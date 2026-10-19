import {
  MobileLibraryCardSkeleton,
  MobileLibraryGridSkeletonRow,
} from "../../../components/library/MobileLibraryGridSkeleton";
import { CoverArtworkSkeleton } from "../../../components/library/CoverArtworkSkeleton";

/** Compatibility names retained for the Books shelf card/image lifecycle. */
export const SourceShelfSkeletonCover = CoverArtworkSkeleton;
export const SourceShelfSkeletonCard = MobileLibraryCardSkeleton;

/** Loading rows live in the same LegendList layer as resolved rows. */
export function SourceShelfSkeletonRow({ label }: { label: string }) {
  return (
    <MobileLibraryGridSkeletonRow
      label={label}
      testID="source-shelf-skeleton-row"
    />
  );
}
