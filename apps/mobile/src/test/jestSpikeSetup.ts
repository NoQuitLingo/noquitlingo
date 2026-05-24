import React from "react";

(globalThis as typeof globalThis & { React?: typeof React }).React = React;

jest.mock("expo-image", () => ({
  Image: "ExpoImage",
}));

jest.mock("lucide-react-native", () => ({
  ArrowRight: () => null,
  Compass: () => null,
}));
