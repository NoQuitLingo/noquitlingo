import { StyleSheet } from "react-native";

import { colorTokens, rgbaToken, shadowTokens } from "../../../styles/tokens";
import { coverOverlayActionStyles } from "../coverOverlayActionStyles";

export const styles = StyleSheet.create({
  pageShell: {
    flex: 1,
    backgroundColor: colorTokens.surface.canvas,
  },
  backgroundGradientTop: {
    ...StyleSheet.absoluteFill,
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
  detailOverlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: colorTokens.surface.canvas,
    zIndex: 10,
  },
  glassCard: {
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.96),
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colorTokens.border.subtle,
    ...shadowTokens.soft,
  },
  neutralBorderSurface: {
    borderColor: colorTokens.border.default,
    backgroundColor: colorTokens.surface.raised,
    borderWidth: 1,
  },
  sourceSelectorSection: {
    marginBottom: 14,
  },
  sourceSummaryRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 8,
  },
  collectionFilterSection: {
    marginBottom: 14,
  },
  collectionFilterTitle: {
    color: colorTokens.text.muted,
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.7,
    marginBottom: 8,
    textTransform: "uppercase",
  },
  collectionFilterContent: {
    gap: 8,
    paddingRight: 16,
  },
  collectionFilterChip: {
    alignItems: "center",
    borderColor: colorTokens.border.default,
    borderRadius: 999,
    borderWidth: 1,
    flexDirection: "row",
    gap: 6,
    minHeight: 34,
    paddingHorizontal: 12,
  },
  collectionFilterChipActive: {
    backgroundColor: colorTokens.action.primaryBg,
    borderColor: colorTokens.action.primaryBg,
  },
  collectionFilterChipInactive: {
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.96),
  },
  librarySearchSection: {
    marginBottom: 14,
  },
  librarySearchShell: {
    alignItems: "center",
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.96),
    borderColor: colorTokens.border.default,
    borderRadius: 16,
    borderWidth: 1,
    flexDirection: "row",
    minHeight: 44,
    paddingHorizontal: 13,
    ...shadowTokens.soft,
  },
  librarySearchInput: {
    color: colorTokens.text.primary,
    flex: 1,
    fontSize: 14,
    minHeight: 42,
    paddingHorizontal: 10,
    paddingVertical: 0,
  },
  librarySearchClearButton: {
    alignItems: "center",
    backgroundColor: colorTokens.surface.raised,
    borderRadius: 999,
    height: 28,
    justifyContent: "center",
    width: 28,
  },
  sourceSegmentedControl: {
    flexDirection: "row",
    gap: 4,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colorTokens.border.default,
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.96),
    padding: 4,
    ...shadowTokens.soft,
  },
  sourceSegmentButton: {
    flex: 1,
    minHeight: 38,
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    gap: 5,
    borderRadius: 999,
    paddingHorizontal: 7,
  },
  sourceSegmentButtonActive: {
    backgroundColor: colorTokens.action.primaryBg,
  },
  sourceSegmentButtonInactive: {
    backgroundColor: "transparent",
  },
  sourceSegmentCountActive: {
    borderRadius: 999,
    paddingHorizontal: 6,
    paddingVertical: 2,
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.18),
  },
  sourceSegmentCountInactive: {
    borderRadius: 999,
    paddingHorizontal: 6,
    paddingVertical: 2,
    backgroundColor: colorTokens.surface.canvas,
  },
  refreshIconButton: {
    width: 42,
    height: 42,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 999,
    borderWidth: 1,
    borderColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.35),
    backgroundColor: colorTokens.text.primary,
    ...shadowTokens.accent,
  },
  disabledControl: {
    opacity: 0.5,
  },
  libraryListContent: {
    paddingBottom: 140,
  },
  sourcePagerViewport: {
    flex: 1,
    overflow: "hidden",
  },
  libraryGridRow: {
    columnGap: 12,
  },
  libraryGridCell: {
    width: "100%",
    marginBottom: 12,
  },
  libraryItemShell: {
    overflow: "visible",
  },
  libraryItemCover: {
    borderColor: colorTokens.border.default,
    width: "100%",
    aspectRatio: 2 / 3,
    position: "relative",
    ...shadowTokens.soft,
  },
  libraryStatusBadge: {
    alignItems: "center",
    borderColor: rgbaToken(colorTokens.surface.cardRgb, 0.72),
    backgroundColor: rgbaToken(colorTokens.surface.inverseRgb, 0.72),
    borderRadius: 999,
    borderWidth: 1,
    flexDirection: "row",
    gap: 4,
    maxWidth: "88%",
    paddingHorizontal: 8,
    paddingVertical: 4,
    position: "absolute",
    right: 8,
    top: 8,
    zIndex: 20,
  },
  libraryStatusBadgeInfo: {
    borderColor: rgbaToken(colorTokens.status.infoRgb, 0.45),
  },
  libraryStatusBadgeWarning: {
    borderColor: rgbaToken(colorTokens.status.warningRgb, 0.55),
  },
  libraryStatusBadgeMuted: {
    borderColor: rgbaToken(colorTokens.overlay.whiteRgb, 0.25),
  },
  libraryStatusBadgeText: {
    color: colorTokens.text.inverse,
    fontSize: 10,
    fontWeight: "800",
  },
  libraryStatusHint: {
    color: colorTokens.text.muted,
    fontSize: 11,
    lineHeight: 15,
    marginTop: 4,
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
    borderRadius: 16,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: colorTokens.border.default,
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.84),
  },
  infoBanner: {
    borderColor: colorTokens.border.default,
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.95),
    borderWidth: 1,
    borderRadius: 16,
  },
});
