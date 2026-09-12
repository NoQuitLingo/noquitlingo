import { renderAsync, screen } from "@testing-library/react-native/pure";
import { View } from "react-native";
import { BookOpen, Circle, PanelLeft } from "lucide-react-native";
import { describe, expect, it } from "vitest";

describe("SVG test runtime boundary", () => {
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
