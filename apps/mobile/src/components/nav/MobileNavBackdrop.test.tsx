import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", async () => {
  const React = await import("react");

  return {
    StyleSheet: {
      absoluteFillObject: {
        position: "absolute",
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
      },
      create: (styles: unknown) => styles,
    },
    View: (props: Record<string, unknown>) =>
      React.createElement("View", props, props.children as React.ReactNode),
  };
});

import {
  mobileNavBackdropStyles,
} from "./MobileNavBackdrop";
import { colorTokens } from "../../styles/tokens";

describe("MobileNavBackdrop", () => {
  it("uses the same neutral page foundation as the web nav dashboard", () => {
    expect(mobileNavBackdropStyles.container).toMatchObject({
      backgroundColor: colorTokens.bg.base,
    });
    expect(mobileNavBackdropStyles.topSurfaceWash).toMatchObject({
      backgroundColor: colorTokens.bg.elevated,
    });
    expect(mobileNavBackdropStyles.middleSurfaceWash).toMatchObject({
      backgroundColor: colorTokens.bg.surface,
    });
  });

  it("does not add circular decorative glow layers", () => {
    expect(mobileNavBackdropStyles).not.toHaveProperty("primaryGlow");
    expect(mobileNavBackdropStyles).not.toHaveProperty("secondaryGlow");
  });
});
