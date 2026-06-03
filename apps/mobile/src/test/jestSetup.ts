import React from "react";

const mockLocalStorageData = new Map<string, string>();

Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    clear: () => mockLocalStorageData.clear(),
    getItem: (key: string) => mockLocalStorageData.get(key) ?? null,
    removeItem: (key: string) => {
      mockLocalStorageData.delete(key);
    },
    setItem: (key: string, value: string) => {
      mockLocalStorageData.set(key, value);
    },
  },
});

(globalThis as typeof globalThis & { React?: typeof React }).React = React;

jest.mock("expo-image", () => ({
  Image: "ExpoImage",
}));

jest.mock("lucide-react-native", () => ({
  ArrowRight: () => null,
  Compass: () => null,
  Download: () => null,
  ListMusic: () => null,
  ListPlus: () => null,
  MoreHorizontal: () => null,
  X: () => null,
}));
