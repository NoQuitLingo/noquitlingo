import { renderAsync, screen } from "@testing-library/react-native/pure";
import { View } from "react-native";
import { BookOpen, Circle, PanelLeft } from "lucide-react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { describe, expect, it } from "vitest";

describe("SVG test runtime boundary", () => {
  it("mounts gradient artwork without loading the native SVG runtime", async () => {
    await renderAsync(
      <Svg testID="gradient-container" width={20} height={20}>
        <Defs>
          <LinearGradient id="test-gradient" x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0" stopOpacity={0.1} />
            <Stop offset="1" stopOpacity={0.9} />
          </LinearGradient>
        </Defs>
        <Rect width={20} height={20} fill="url(#test-gradient)" />
      </Svg>,
    );
    expect(screen.getByTestId("gradient-container")).toBeTruthy();
  });

  it.each([BookOpen, Circle, PanelLeft])(
    "mounts a real Lucide icon without loading the native SVG runtime",
    async (Icon) => {
      await renderAsync(
        <View testID="icon-container">
          <Icon size={20} />
        </View>,
      );
      expect(screen.getByTestId("icon-container")).toBeTruthy();
    },
  );
});
