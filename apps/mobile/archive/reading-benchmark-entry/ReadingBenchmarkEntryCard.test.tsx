import React from "react";
import { describe, expect, it, vi } from "vitest";

import { fireEvent, screen } from "@testing-library/react-native/pure";

import { renderWithProviders } from "../../src/test/renderWithProviders";
import { ReadingBenchmarkEntryCard } from "./ReadingBenchmarkEntryCard";

vi.mock("lucide-react-native", () => ({
  ArrowRight: () => null,
}));

describe("ReadingBenchmarkEntryCard", () => {
  it("opens the benchmark from the home dashboard", () => {
    const onPress = vi.fn();

    renderWithProviders(<ReadingBenchmarkEntryCard onPress={onPress} />);

    fireEvent.press(screen.getByText("Open Reading Benchmark"));

    expect(onPress).toHaveBeenCalledTimes(1);
  });
});
