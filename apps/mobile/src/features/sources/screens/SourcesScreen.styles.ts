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
    borderRadius: 28,
    borderWidth: 1,
    borderColor: colorTokens.border.subtle,
    shadowColor: colorTokens.text.primary,
    shadowOpacity: 0.12,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 12 },
    elevation: 6,
  },
  primaryButtonDisabled: {
    opacity: 0.5,
  },
  searchInputShell: {
    backgroundColor: rgbaToken(colorTokens.surface.canvasRgb, 0.96),
    borderRadius: 16,
    borderColor: colorTokens.border.default,
    borderWidth: 1,
  },
  neutralBorderSurface: {
    borderColor: colorTokens.border.default,
    backgroundColor: colorTokens.surface.raised,
    borderWidth: 1,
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
  coverStackFrame: {
    height: 108,
    width: 260,
    alignSelf: "center",
    position: "relative",
  },
  coverStackCard: {
    position: "absolute",
    overflow: "hidden",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: rgbaToken(colorTokens.surface.cardRgb, 0.75),
    shadowColor: colorTokens.text.primary,
    shadowOpacity: 0.12,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 6 },
    elevation: 4,
  },
  coverStackOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.12),
  },
  coverMediaFill: {
    width: "100%",
    height: "100%",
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
  refreshButton: {
    borderColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.35),
    backgroundColor: colorTokens.text.primary,
  },
  libraryRefreshButton: {
    minHeight: 40,
    justifyContent: "center",
  },
  libraryBackgroundBadge: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colorTokens.border.default,
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.9),
    paddingHorizontal: 12,
    paddingVertical: 6,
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
  libraryGridCellRaised: {
    zIndex: 40,
    elevation: 10,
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
  libraryMenuButton: {
    ...coverOverlayActionStyles.actionButton,
    marginLeft: 6,
  },
  libraryDownloadMenu: {
    position: "absolute",
    right: 0,
    top: 42,
    zIndex: 50,
    width: 176,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: colorTokens.border.subtle,
    backgroundColor: rgbaToken(colorTokens.surface.raisedRgb, 0.98),
    shadowColor: colorTokens.text.primary,
    shadowOpacity: 0.14,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 10 },
    elevation: 8,
  },
  libraryDownloadMenuItem: {
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  modeChipNative: {
    borderColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.18),
    backgroundColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.08),
  },
  modeChipFallback: {
    borderColor: colorTokens.border.default,
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.9),
  },
  subtlePrimaryChip: {
    borderColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.2),
    backgroundColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.1),
  },
  subtleWarningChip: {
    borderColor: rgbaToken(colorTokens.status.warningRgb, 0.5),
    backgroundColor: rgbaToken(colorTokens.status.warningRgb, 0.12),
  },
  subtleWarningText: {
    color: colorTokens.status.warning,
  },
  subtleMutedText: {
    color: colorTokens.text.muted,
  },
  primaryGhostButton: {
    borderColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.5),
    backgroundColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.1),
  },
  coverActionButton: {
    ...coverOverlayActionStyles.actionButton,
  },
  coverActionButtonCompleted: {
    ...coverOverlayActionStyles.actionButtonCompleted,
  },
  coverActionButtonBusy: {
    ...coverOverlayActionStyles.actionButtonBusy,
  },
  progressTrack: {
    height: 6,
    borderRadius: 999,
    overflow: "hidden",
    backgroundColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.12),
  },
  progressFill: {
    height: 6,
    borderRadius: 999,
    backgroundColor: colorTokens.text.primary,
  },
  emptyCard: {
    borderRadius: 24,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: colorTokens.border.default,
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.84),
  },
  emptyPrimaryButton: {
    borderColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.28),
    backgroundColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.08),
  },
  infoBanner: {
    borderColor: colorTokens.border.default,
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.95),
    borderWidth: 1,
    borderRadius: 18,
  },
});
