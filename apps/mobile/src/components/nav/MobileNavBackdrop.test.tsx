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

import { mobileNavBackdropStyles } from "./MobileNavBackdrop";
import { colorTokensByTheme } from "../../styles/tokens";

describe("MobileNavBackdrop", () => {
  it("uses the same neutral page foundation as the web nav dashboard", () => {
    expect(mobileNavBackdropStyles.light.container).toMatchObject({
      backgroundColor: colorTokensByTheme.light.surface.canvas,
    });
  });

  it("does not create fixed vertical wash bands behind scrolling content", () => {
    expect(mobileNavBackdropStyles.light).not.toHaveProperty("topSurfaceWash");
    expect(mobileNavBackdropStyles.light).not.toHaveProperty(
      "middleSurfaceWash",
    );
  });

  it("does not add circular decorative glow layers", () => {
    expect(mobileNavBackdropStyles.light).not.toHaveProperty("primaryGlow");
    expect(mobileNavBackdropStyles.light).not.toHaveProperty("secondaryGlow");
  });
});
