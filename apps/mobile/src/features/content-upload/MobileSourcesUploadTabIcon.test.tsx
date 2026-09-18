import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react-native/pure";

const fixture = vi.hoisted(() => ({
  snapshot: {
    items: [],
    totalCount: 0,
    activeCount: 0,
    finishedCount: 0,
    readyCount: 0,
    failedCount: 0,
    isActive: false,
  },
}));

vi.mock("react-native", async () => {
  const ReactModule = await import("react");
  const { createReactNativeMock } =
    await import("../../test/reactNativeTestingMocks");
  return createReactNativeMock(ReactModule);
});

vi.mock("lucide-react-native", () => {
  const Icon = (props: Record<string, unknown>) =>
    React.createElement("Icon", props);
  return { AlertCircle: Icon, BookOpen: Icon };
});

vi.mock("./MobileContentUploadProvider", () => ({
  useMobileContentUploadSnapshot: () => fixture.snapshot,
}));

import {
  MobileSourcesUploadTabButton,
  MobileSourcesUploadTabIcon,
} from "./MobileSourcesUploadTabIcon";

describe("MobileSourcesUploadTabIcon", () => {
  beforeEach(() => {
    Object.assign(fixture.snapshot, {
      items: [],
      totalCount: 0,
      activeCount: 0,
      finishedCount: 0,
      readyCount: 0,
      failedCount: 0,
      isActive: false,
    });
  });

  it("keeps the Sources icon visually unchanged while uploads are active", () => {
    Object.assign(fixture.snapshot, {
      activeCount: 1,
      failedCount: 0,
      isActive: true,
      totalCount: 1,
    });
    render(<MobileSourcesUploadTabIcon color="#333333" size={14} />);

    expect(
      screen.queryByTestId("sources-upload-active-indicator", {
        includeHiddenElements: true,
      }),
    ).toBeNull();
    expect(
      screen.queryByTestId("sources-upload-attention-indicator", {
        includeHiddenElements: true,
      }),
    ).toBeNull();
  });

  it("keeps an attention mark after a failed upload", () => {
    Object.assign(fixture.snapshot, {
      activeCount: 0,
      failedCount: 1,
      isActive: false,
      totalCount: 1,
    });
    render(<MobileSourcesUploadTabIcon color="#333333" size={14} />);

    expect(
      screen.getByTestId("sources-upload-attention-indicator", {
        includeHiddenElements: true,
      }),
    ).toBeTruthy();
    expect(
      screen.queryByTestId("sources-upload-active-indicator", {
        includeHiddenElements: true,
      }),
    ).toBeNull();
  });

  it("scopes the dynamic upload label to the Sources tab button", () => {
    Object.assign(fixture.snapshot, {
      activeCount: 1,
      failedCount: 0,
      isActive: true,
      totalCount: 1,
    });
    render(<MobileSourcesUploadTabButton testID="sources-tab-button" />);

    expect(screen.getByLabelText("Sources, upload in progress")).toBeTruthy();
  });
});
