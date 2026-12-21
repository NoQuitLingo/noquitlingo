import type { ReactNode } from "react";
import {
  Modal,
  Pressable,
  View,
  Text,
  useWindowDimensions,
} from "react-native";
import {
  GestureDetector,
  GestureHandlerRootView,
} from "react-native-gesture-handler";
import Reanimated from "react-native-reanimated";
import { X } from "lucide-react-native";
import { modalSupportedOrientations, useModalInsets } from "../../../components/ui/modalLayout";
import { useModalSheetMotion } from "../../../components/ui/useModalSheetMotion";
import { rgbaToken } from "../../../styles/tokens";
import { useMobileTheme } from "../../../theme/mobileThemeContext";

/** Shared reading drawer chrome; each caller owns its virtualized list and actions. */
export function ReadingDrawer({
  visible,
  title,
  subtitle,
  closeLabel,
  onClose,
  children,
  testIDPrefix,
}: {
  visible: boolean;
  title: string;
  subtitle?: string;
  closeLabel: string;
  onClose: () => void;
  children: ReactNode;
  testIDPrefix: string;
}) {
  const { height } = useWindowDimensions();
  const insets = useModalInsets();
  const { colors } = useMobileTheme();
  const motion = useModalSheetMotion(visible, onClose, height);
  if (!motion.presented) return null;

  return (
    <Modal
      supportedOrientations={modalSupportedOrientations}
      testID={`${testIDPrefix}-modal`}
      visible
      transparent
      animationType="none"
      onRequestClose={motion.close}
    >
      <GestureHandlerRootView
        testID={`${testIDPrefix}-gesture-root`}
        style={{ flex: 1 }}
      >
        <View
          accessibilityViewIsModal
          onAccessibilityEscape={motion.close}
          style={{ flex: 1, justifyContent: "flex-end" }}
        >
          <Reanimated.View
            style={[
              { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
              motion.backdropStyle,
            ]}
            pointerEvents={motion.backdropVisible ? "auto" : "none"}
          >
            <Pressable
              testID={`${testIDPrefix}-backdrop`}
              accessible={false}
              importantForAccessibility="no"
              pointerEvents={motion.backdropVisible ? "auto" : "none"}
              onPress={motion.close}
              style={{
                position: "absolute",
                top: 0,
                right: 0,
                bottom: 0,
                left: 0,
                backgroundColor: motion.backdropVisible
                  ? rgbaToken(colors.overlay.scrimRgb, 0.28)
                  : "transparent",
              }}
            />
          </Reanimated.View>
          <Reanimated.View
            testID={testIDPrefix}
            pointerEvents={motion.backdropVisible ? "auto" : "none"}
            accessibilityElementsHidden={!motion.backdropVisible}
            importantForAccessibility={
              motion.backdropVisible ? "auto" : "no-hide-descendants"
            }
            style={[
              {
                maxHeight: Math.round(height * 0.72),
                overflow: "hidden",
                borderTopLeftRadius: 28,
                borderTopRightRadius: 28,
                backgroundColor: colors.surface.raised,
                shadowColor: colors.overlay.scrim,
                shadowOpacity: 0.12,
                shadowRadius: 18,
                shadowOffset: { width: 0, height: -4 },
                elevation: 24,
              },
              insets.sidePadding,
              motion.sheetStyle,
            ]}
          >
            <GestureDetector gesture={motion.gesture}>
              <View
                testID={`${testIDPrefix}-drag-area`}
                accessible={false}
                importantForAccessibility="no"
                style={{
                  alignItems: "center",
                  minHeight: 44,
                  justifyContent: "center",
                }}
              >
                <View
                  testID={`${testIDPrefix}-drag-handle`}
                  style={{
                    width: 42,
                    height: 4,
                    borderRadius: 999,
                    backgroundColor: colors.action.secondaryBg,
                  }}
                />
              </View>
            </GestureDetector>
            <View style={{ flexShrink: 1, paddingHorizontal: 20 }}>
              <View
                style={{
                  marginBottom: 16,
                  flexDirection: "row",
                  alignItems: "flex-start",
                  justifyContent: "space-between",
                }}
              >
                <View style={{ flex: 1, paddingEnd: 12 }}>
                  <Text
                    accessibilityRole="header"
                    style={{
                      color: colors.text.primary,
                      fontSize: 22,
                      lineHeight: 28,
                      fontWeight: "700",
                    }}
                  >
                    {title}
                  </Text>
                  {subtitle ? (
                    <Text
                      numberOfLines={2}
                      style={{
                        color: colors.text.secondary,
                        fontSize: 12,
                        lineHeight: 18,
                        marginTop: 4,
                      }}
                    >
                      {subtitle}
                    </Text>
                  ) : null}
                </View>
                <Pressable
                  testID={`${testIDPrefix}-close`}
                  accessibilityRole="button"
                  accessibilityLabel={closeLabel}
                  onPress={motion.close}
                  hitSlop={10}
                  style={{ padding: 4 }}
                >
                  <X size={20} color={colors.text.muted} />
                </Pressable>
              </View>
              {children}
            </View>
          </Reanimated.View>
        </View>
      </GestureHandlerRootView>
    </Modal>
  );
}
