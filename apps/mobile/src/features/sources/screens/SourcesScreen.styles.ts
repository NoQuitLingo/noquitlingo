import { StyleSheet } from "react-native";

import { colorTokens, rgbaToken } from "../../../styles/tokens";
import { coverOverlayActionStyles } from "../coverOverlayActionStyles";

export const styles = StyleSheet.create({
  pageShell: {
    flex: 1,
    backgroundColor: colorTokens.surface.canvas,
  },
  backgroundGradientTop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: colorTokens.surface.card,
  },
  backgroundGradientMiddle: {
    position: "absolute",
    left: 0,
    right: 0,
    top: "25%",
    bottom: 0,
    backgroundColor: rgbaToken(colorTokens.surface.canvasRgb, 0.92),
  },
  foregroundLayer: {
    flex: 1,
  },
  glassCard: {
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.96),
    borderRadius: 24,
    borderWidth: 1,
    borderColor: colorTokens.border.subtle,
    shadowColor: colorTokens.text.primary,
    shadowOpacity: 0.1,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 10 },
    elevation: 5,
  },
  elevatedGlassCard: {
    backgroundColor: rgbaToken(colorTokens.surface.raisedRgb, 0.98),
    borderRadius: 24,
    borderWidth: 1,
    borderColor: colorTokens.border.subtle,
    shadowColor: colorTokens.text.primary,
    shadowOpacity: 0.12,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 12 },
    elevation: 6,
  },
  neutralBorderSurface: {
    borderColor: colorTokens.border.default,
    backgroundColor: colorTokens.surface.raised,
    borderWidth: 1,
  },
  selectorButton: {
    borderColor: colorTokens.border.default,
    backgroundColor: rgbaToken(colorTokens.surface.canvasRgb, 0.96),
    borderWidth: 1,
    borderRadius: 16,
  },
  selectorMenu: {
    borderColor: colorTokens.border.default,
    backgroundColor: rgbaToken(colorTokens.surface.raisedRgb, 0.98),
    borderWidth: 1,
    borderRadius: 18,
    shadowColor: colorTokens.text.primary,
    shadowOpacity: 0.12,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 10 },
    elevation: 6,
  },
  selectorMenuItemActive: {
    borderColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.18),
    backgroundColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.08),
  },
  selectorMenuItemInactive: {
    borderColor: "transparent",
    backgroundColor: "transparent",
  },
  sourceTypeBadge: {
    borderColor: colorTokens.border.default,
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.9),
  },
  subtleBadge: {
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  primaryButton: {
    minHeight: 40,
    justifyContent: "center",
    borderColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.35),
    backgroundColor: colorTokens.text.primary,
  },
  libraryListContent: {
    paddingBottom: 140,
  },
  libraryGridRow: {
    justifyContent: "space-between",
  },
  libraryGridCell: {
    width: "48.2%",
    marginBottom: 16,
  },
  libraryItemShell: {
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.97),
    borderColor: colorTokens.border.subtle,
    borderRadius: 24,
    borderWidth: 1,
    shadowColor: colorTokens.text.primary,
    shadowOpacity: 0.1,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 10 },
    elevation: 5,
    overflow: "visible",
  },
  libraryItemCover: {
    borderColor: rgbaToken(colorTokens.surface.subtleRgb, 0.86),
    width: "100%",
    aspectRatio: 2 / 3,
    position: "relative",
  },
  libraryCoverFallbackPanel: {
    borderColor: rgbaToken(colorTokens.overlay.whiteRgb, 0.28),
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.78),
  },
  libraryStatusBadge: {
    borderColor: rgbaToken(colorTokens.surface.cardRgb, 0.8),
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.92),
  },
  libraryCoverButtonRow: {
    position: "absolute",
    right: 8,
    top: 8,
    zIndex: 30,
    flexDirection: "row",
    alignItems: "center",
  },
  coverActionButton: {
    ...coverOverlayActionStyles.actionButton,
  },
  coverActionButtonCompleted: {
    ...coverOverlayActionStyles.actionButtonCompleted,
  },
  coverMediaFill: {
    width: "100%",
    height: "100%",
  },
  modeChipNative: {
    borderColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.18),
    backgroundColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.08),
  },
  modeChipFallback: {
    borderColor: colorTokens.border.default,
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.9),
  },
  emptyCard: {
    borderRadius: 24,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: colorTokens.border.default,
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.84),
  },
  infoBanner: {
    borderColor: colorTokens.border.default,
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.95),
    borderWidth: 1,
    borderRadius: 18,
  },
});
