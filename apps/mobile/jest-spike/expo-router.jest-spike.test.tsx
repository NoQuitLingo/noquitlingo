import React from "react";
import { Text } from "react-native";
import { renderRouter, screen } from "expo-router/testing-library";

describe("Jest spike Expo Router", () => {
  it("renders a minimal route fixture", () => {
    renderRouter({ index: () => <Text>Router spike</Text> });

    expect(screen.getByText("Router spike")).toBeTruthy();
  });
});
