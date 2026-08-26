import React from "react";
import { render, waitFor } from "@testing-library/react-native";

const mockDismissTo = jest.fn();

jest.mock("expo-router", () => ({
  useRouter: () => ({ dismissTo: mockDismissTo }),
}));

import LegacyNavRoute from "../../app/nav";

describe("legacy mobile nav route", () => {
  beforeEach(() => {
    mockDismissTo.mockClear();
  });

  it("dismisses to the existing Home tab instead of stacking another navigator", async () => {
    render(<LegacyNavRoute />);

    await waitFor(() => {
      expect(mockDismissTo).toHaveBeenCalledWith("/(tabs)/nav");
    });
  });
});
