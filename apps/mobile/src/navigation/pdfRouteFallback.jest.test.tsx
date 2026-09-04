import React from "react";
import { act, render } from "@testing-library/react-native";

const mockRoute = {
  replace: jest.fn(),
};
let mockReaderUnavailable: (() => void) | undefined;

jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ itemId: "pdf id" }),
  useRouter: () => ({ replace: mockRoute.replace }),
}));

jest.mock("../features/pdf-webview/WebViewPdfReaderScreen", () => ({
  WebViewPdfReaderScreen: ({
    onReaderUnavailable,
  }: {
    onReaderUnavailable?: () => void;
  }) => {
    mockReaderUnavailable = onReaderUnavailable;
    return null;
  },
}));

import PdfReaderRoute from "../../app/pdf/[itemId]";

describe("PdfReaderRoute", () => {
  beforeEach(() => {
    mockRoute.replace.mockClear();
    mockReaderUnavailable = undefined;
  });

  it("replaces an unavailable WebView reader with the native visual fallback", () => {
    render(<PdfReaderRoute />);

    act(() => mockReaderUnavailable?.());

    expect(mockRoute.replace).toHaveBeenCalledWith("/pdf-visual/pdf%20id");
  });
});
