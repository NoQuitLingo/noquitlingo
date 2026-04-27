import type { ViewStyle } from "react-native";
import { colorTokens, rgbaToken } from "./tokens";

export const surfaceStyles = {
  appRoot: {
    flex: 1,
    backgroundColor: colorTokens.bg.base,
  } satisfies ViewStyle,
  page: {
    flex: 1,
    backgroundColor: colorTokens.bg.base,
  } satisfies ViewStyle,
  pageBackground: {
    backgroundColor: colorTokens.bg.base,
  } satisfies ViewStyle,
  card: {
    backgroundColor: colorTokens.bg.surface,
    borderColor: colorTokens.border.default,
  } satisfies ViewStyle,
  elevatedCard: {
    backgroundColor: colorTokens.bg.elevated,
    borderColor: colorTokens.border.default,
  } satisfies ViewStyle,
  glassCard: {
    backgroundColor: rgbaToken("249, 250, 251", 0.94),
    borderColor: colorTokens.border.subtle,
    shadowColor: colorTokens.text.primary,
    shadowOpacity: 0.08,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 8 },
    elevation: 2,
  } satisfies ViewStyle,
  subtleCard: {
    backgroundColor: colorTokens.bg.surface,
    borderColor: colorTokens.border.subtle,
  } satisfies ViewStyle,
  softGlassCard: {
    backgroundColor: rgbaToken("255, 255, 255", 0.82),
    borderColor: colorTokens.border.subtle,
  } satisfies ViewStyle,
  input: {
    backgroundColor: colorTokens.bg.surface,
    borderColor: colorTokens.border.default,
  } satisfies ViewStyle,
  headerBorder: {
    borderBottomColor: colorTokens.border.default,
  } satisfies ViewStyle,
} as const;
