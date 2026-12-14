import type { ReactNode } from "react";
import type { ColorValue } from "react-native";

export interface NativeBottomSheetProps {
  visible: boolean;
  onDismiss: () => void;
  /** Single fixed-height iOS sheet: close the presentation before releasing its owner. */
  iosRequestClose?: () => void;
  children: ReactNode;
  snapPoints?: Array<string | number>;
  initialIndex?: number;
  dismissible?: boolean;
  /** Android: reserve vertical content drags for the child; keep handle, back and scrim dismissal. */
  androidDragFromHandleOnly?: boolean;
  maxDynamicHeightRatio?: number;
  showDragIndicator?: boolean;
  backgroundColor?: ColorValue;
  testID?: string;
  backdropTestID?: string;
}
