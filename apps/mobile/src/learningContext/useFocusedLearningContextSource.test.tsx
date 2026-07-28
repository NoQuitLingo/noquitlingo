import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearLearningContextForTest,
  getLearningContextSnapshot,
  type LearningContextSurface,
} from "@lumoralingo/shared";

let focusedEffect: (() => void | (() => void)) | null = null;

vi.mock("expo-router", () => ({
  useFocusEffect: (effect: () => void | (() => void)) => {
    focusedEffect = effect;
  },
}));

import { useFocusedLearningContextSource } from "./useFocusedLearningContextSource";

const surface: LearningContextSurface = {
  id: "mobile:test",
  platform: "mobile",
  kind: "review",
  priority: 40,
  updatedAt: "2026-07-27T00:00:00.000Z",
  resource: { type: "review_set", id: "review-1" },
  focus: {
    type: "review",
    sentences: [{ index: 0, text: "Review sentence." }],
  },
};

function Harness() {
  useFocusedLearningContextSource("mobile:test", {
    surface,
    role: "primary",
    attention: "focused",
  });
  return null;
}

describe("useFocusedLearningContextSource", () => {
  beforeEach(() => {
    clearLearningContextForTest();
    focusedEffect = null;
  });

  it("registers only while focused and removes immediately on blur", () => {
    let renderer: ReactTestRenderer;
    act(() => {
      renderer = create(<Harness />);
    });
    expect(getLearningContextSnapshot().activeSurface).toBeUndefined();

    let blur: void | (() => void);
    act(() => {
      blur = focusedEffect?.();
    });
    expect(getLearningContextSnapshot().activeSurface?.id).toBe("mobile:test");

    act(() => {
      if (typeof blur === "function") blur();
    });
    expect(getLearningContextSnapshot().activeSurface).toBeUndefined();

    act(() => renderer.unmount());
  });
});
