import {
  MobileLibraryCardSkeleton,
  MobileLibraryCoverSkeleton,
  MobileLibraryGridSkeletonRow,
} from "../../../components/library/MobileLibraryGridSkeleton";

/** Compatibility names retained for the Books shelf card/image lifecycle. */
export const SourceShelfSkeletonCover = MobileLibraryCoverSkeleton;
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
