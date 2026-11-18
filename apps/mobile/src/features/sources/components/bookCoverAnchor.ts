import { AccessibilityInfo, findNodeHandle, type View } from "react-native";
import type {
  BookCoverAnchor,
  CoverArtwork,
  CoverRect,
} from "./bookModeLayout";

export type MountedBookCover = {
  itemId: number;
  identity: string;
  view: View;
  artwork: () => CoverArtwork | null;
  focus: () => void;
};
export type BookCoverRegistry = {
  invalidate: () => void;
  register: (cover: MountedBookCover) => () => void;
  measure: (
    itemId: number,
    identity: string,
  ) => Promise<BookCoverAnchor | null>;
  restoreFocus: (
    itemId: number,
    identity: string,
    isCurrent: () => boolean,
  ) => Promise<boolean>;
};

/** Native measurement can fail to call back after recycling/unmount. Never let
 * optional geometry hold a user action (or retain a modal) indefinitely. */
export function measureCoverView(view: View | null): Promise<CoverRect | null> {
  if (!view) return Promise.resolve(null);
  return new Promise((resolve) => {
    const deadline = setTimeout(() => resolve(null), 80);
    view.measureInWindow((x, y, width, height) => {
      clearTimeout(deadline);
      resolve({ x, y, width, height });
    });
  });
}

export function focusBookControl(view: Parameters<typeof findNodeHandle>[0]) {
  const node = findNodeHandle(view);
  if (node != null) AccessibilityInfo.setAccessibilityFocus(node);
}
