import { Modal } from "react-native";

import { ConfirmationSheetContent } from "./ConfirmationSheetContent";
import type { ConfirmationSheetProps } from "./ConfirmationSheet.shared";
import { modalSupportedOrientations } from "./modalLayout";

/** Non-native fallback. Metro picks the SwiftUI or Compose file on mobile. */
export function ConfirmationSheet(props: ConfirmationSheetProps) {
  return (
    <Modal
      accessibilityViewIsModal
      supportedOrientations={modalSupportedOrientations}
      transparent
      animationType="fade"
      presentationStyle="overFullScreen"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={() => {
        if (!props.busy) props.onCancel();
      }}
      visible
      testID={`${props.testID ?? "confirmation"}-modal`}
    >
      <ConfirmationSheetContent {...props} />
    </Modal>
  );
}
