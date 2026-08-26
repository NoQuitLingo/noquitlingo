import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearCurrentActivityForTest,
  getCurrentActivityContext,
  type ActivityContributionV1,
} from "@lumoralingo/shared/current-activity";

let focusedEffect: (() => void | (() => void)) | null = null;

vi.mock("expo-router", () => ({
  useFocusEffect: (effect: () => void | (() => void)) => {
    focusedEffect = effect;
  },
}));

import { useFocusedActivitySource } from "./useFocusedActivitySource";

const contribution: ActivityContributionV1 = {
  id: "mobile:test",
  platform: "mobile",
  domain: "review",
  activity: "reviewing",
  title: "Review",
  priority: 40,
  updatedAt: "2026-07-27T00:00:00.000Z",
  resource: { type: "review_set", id: "review-1" },
  state: {
    type: "review",
    sentences: [{ index: 0, text: "Review sentence." }],
  },
};

function Harness() {
  useFocusedActivitySource("mobile:test", {
    contribution,
    role: "primary",
    attention: "focused",
  });
  return null;
}

describe("useFocusedActivitySource", () => {
  beforeEach(() => {
    clearCurrentActivityForTest();
    focusedEffect = null;
  });

  it("registers only while focused and removes immediately on blur", () => {
    let renderer: ReactTestRenderer;
    act(() => {
      renderer = create(<Harness />);
    });
    expect(getCurrentActivityContext().ongoing.primary).toBeUndefined();

    let blur: void | (() => void);
    act(() => {
      blur = focusedEffect?.();
    });
    expect(getCurrentActivityContext().ongoing.primary?.source.sourceId).toBe(
      "mobile:test",
    );

    act(() => {
      if (typeof blur === "function") blur();
    });
    expect(getCurrentActivityContext().ongoing.primary).toBeUndefined();

    act(() => renderer.unmount());
  });
});
