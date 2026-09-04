import { rgbaToken } from "../../styles/tokens";
import { createThemedValues } from "../../theme/mobileTheme";

export const downloadCoverOverlayColorsByTheme = createThemedValues(
  ({ colors }) => rgbaToken(colors.action.primaryBgRgb, 0.12),
);
