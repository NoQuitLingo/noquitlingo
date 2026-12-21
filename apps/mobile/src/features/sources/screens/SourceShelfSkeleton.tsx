import {
  MobileLibraryCardSkeleton,
  MobileLibraryGridSkeletonRow,
} from "../../../components/library/MobileLibraryGridSkeleton";
import { BookCoverArtworkSkeleton } from "../../../components/library/BookCoverArtworkSkeleton";

/** Compatibility names retained for the Books shelf card/image lifecycle. */
export const SourceShelfSkeletonCover = BookCoverArtworkSkeleton;

export function SourceShelfSkeletonCard() {
  return <MobileLibraryCardSkeleton variant="book" />;
}

/** Loading rows live in the same LegendList layer as resolved rows. */
export function SourceShelfSkeletonRow({
  columnCount,
  label,
}: {
  columnCount?: number;
  label: string;
}) {
  return (
    <MobileLibraryGridSkeletonRow
      columnCount={columnCount}
      label={label}
      testID="source-shelf-skeleton-row"
      variant="book"
    />
  );
}
