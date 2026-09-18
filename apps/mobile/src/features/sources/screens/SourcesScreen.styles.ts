import { StyleSheet } from "react-native";

import { rgbaToken } from "../../../styles/tokens";
import { createThemedStyles } from "../../../theme/mobileTheme";
import { coverOverlayActionStylesByTheme } from "../coverOverlayActionStyles";

export const styles = createThemedStyles(({ colors, shadows, themeId }) => ({
  pageShell: {
    flex: 1,
    backgroundColor: colors.surface.canvas,
  },
  foregroundLayer: {
    flex: 1,
  },
  detailOverlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: colors.surface.canvas,
    zIndex: 10,
  },
  glassCard: {
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.96),
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.border.subtle,
    ...shadows.soft,
  },
  neutralBorderSurface: {
    borderColor: colors.border.default,
    backgroundColor: colors.surface.raised,
    borderWidth: 1,
  },
  sourceSelectorSection: {
    marginBottom: 14,
  },
  collectionFilterSection: {
    marginBottom: 14,
  },
  collectionFilterContent: {
    alignItems: "center",
    gap: 8,
    paddingEnd: 16,
  },
  collectionFilterChip: {
    alignItems: "center",
    borderColor: colors.border.default,
    borderRadius: 999,
    borderWidth: 1,
    flexDirection: "row",
    gap: 6,
    minHeight: 44,
    paddingHorizontal: 12,
  },
  collectionFilterLabel: {
    color: colors.text.secondary,
    fontSize: 12,
    fontWeight: "500",
  },
  collectionFilterCount: {
    color: colors.text.muted,
    fontSize: 12,
  },
  collectionFilterLabelActive: {
    color: colors.action.primaryFg,
  },
  collectionFilterChipPressed: {
    backgroundColor: colors.surface.cardHover,
    borderColor: colors.border.hover,
  },
  collectionFilterChipActivePressed: {
    backgroundColor: colors.action.primaryBgPressed,
  },
  collectionFilterChipActive: {
    backgroundColor: colors.action.primaryBg,
    borderColor: colors.action.primaryBg,
  },
  collectionFilterChipInactive: {
    backgroundColor: colors.surface.card,
  },
  librarySearchSection: {
    marginBottom: 14,
  },
  librarySearchShell: {
    alignItems: "center",
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.96),
    borderColor: colors.border.default,
    borderRadius: 16,
    borderWidth: 1,
    flexDirection: "row",
    minHeight: 44,
    paddingHorizontal: 13,
    ...shadows.soft,
  },
  librarySearchInput: {
    color: colors.text.primary,
    flex: 1,
    fontSize: 14,
    minHeight: 42,
    paddingHorizontal: 10,
    paddingVertical: 0,
  },
  librarySearchClearButton: {
    alignItems: "center",
    backgroundColor: colors.surface.raised,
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
    borderColor: colors.border.default,
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.96),
    padding: 4,
    ...shadows.soft,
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
    backgroundColor: colors.action.primaryBg,
  },
  sourceSegmentButtonInactive: {
    backgroundColor: "transparent",
  },
  sourceSegmentCountSlot: {
    minWidth: 26,
    alignItems: "center",
  },
  sourceSegmentCountPending: {
    opacity: 0,
  },
  sourceSegmentCountActive: {
    borderRadius: 999,
    paddingHorizontal: 6,
    paddingVertical: 2,
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.18),
  },
  sourceSegmentCountInactive: {
    borderRadius: 999,
    paddingHorizontal: 6,
    paddingVertical: 2,
    backgroundColor: colors.surface.canvas,
  },
  titleActions: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
  },
  uploadIconButton: {
    alignItems: "center",
    backgroundColor: colors.surface.card,
    borderColor: colors.border.default,
    borderRadius: 999,
    borderWidth: 1,
    height: 44,
    justifyContent: "center",
    width: 44,
    ...shadows.soft,
  },
  refreshIconButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 999,
    borderWidth: 1,
    borderColor: rgbaToken(colors.action.primaryBgRgb, 0.35),
    backgroundColor: colors.text.primary,
    ...shadows.accent,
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
    flexDirection: "row",
    marginBottom: 12,
    width: "100%",
  },
  libraryGridCell: {
    flex: 1,
    minWidth: 0,
  },
  libraryGridSpacer: {
    flex: 1,
    minWidth: 0,
  },
  libraryItemShell: {
    overflow: "visible",
  },
  libraryItemPlaceholder: {
    ...StyleSheet.absoluteFill,
    backgroundColor: colors.surface.canvas,
  },
  libraryItemMetadata: {
    marginTop: 12,
  },
  libraryItemTitle: {
    color: colors.text.primary,
    fontSize: 14,
    fontWeight: "600",
    lineHeight: 20,
    minHeight: 40,
  },
  libraryItemTime: {
    color: colors.text.muted,
    fontSize: 12,
    lineHeight: 16,
    marginTop: 4,
  },
  libraryItemCover: {
    borderColor: colors.border.default,
    width: "100%",
    aspectRatio: 2 / 3,
    position: "relative",
    ...shadows.soft,
  },
  libraryStatusBadge: {
    alignItems: "center",
    borderColor: rgbaToken(colors.surface.cardRgb, 0.72),
    backgroundColor: rgbaToken(colors.surface.inverseRgb, 0.72),
    borderRadius: 999,
    borderWidth: 1,
    flexDirection: "row",
    gap: 4,
    maxWidth: "88%",
    paddingHorizontal: 8,
    paddingVertical: 4,
    position: "absolute",
    end: 8,
    top: 8,
    zIndex: 20,
  },
  libraryStatusBadgeInfo: {
    borderColor: rgbaToken(colors.status.infoRgb, 0.45),
  },
  libraryStatusBadgeWarning: {
    borderColor: rgbaToken(colors.status.warningRgb, 0.55),
  },
  libraryStatusBadgeMuted: {
    borderColor: rgbaToken(colors.overlay.whiteRgb, 0.25),
  },
  libraryStatusBadgeText: {
    color: colors.text.inverse,
    fontSize: 10,
    fontWeight: "800",
  },
  libraryStatusHint: {
    color: colors.text.muted,
    fontSize: 11,
    lineHeight: 15,
    marginTop: 4,
  },
  libraryCoverButtonRow: {
    position: "absolute",
    end: 8,
    top: 8,
    zIndex: 30,
    flexDirection: "row",
    alignItems: "center",
  },
  coverActionButton: {
    ...coverOverlayActionStylesByTheme[themeId].actionButton,
  },
  coverActionButtonCompleted: {
    ...coverOverlayActionStylesByTheme[themeId].actionButtonCompleted,
  },
  coverMediaFill: {
    width: "100%",
    height: "100%",
  },
  modeChipNative: {
    borderColor: rgbaToken(colors.action.primaryBgRgb, 0.18),
    backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.08),
  },
  modeChipFallback: {
    borderColor: colors.border.default,
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.9),
  },
  emptyCard: {
    borderRadius: 16,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: colors.border.default,
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.84),
  },
  infoBanner: {
    borderColor: colors.border.default,
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.95),
    borderWidth: 1,
    borderRadius: 16,
  },
}));
