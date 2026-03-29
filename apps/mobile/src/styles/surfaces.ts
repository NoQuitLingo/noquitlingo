import type { ViewStyle } from "react-native";
import { colorTokens } from "./tokens";

export const surfaceStyles = {
  page: {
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
  subtleCard: {
    backgroundColor: colorTokens.bg.surface,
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
