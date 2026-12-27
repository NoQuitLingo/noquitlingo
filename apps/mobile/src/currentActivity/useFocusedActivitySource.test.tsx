import React from "react";
import { cleanup, render } from "@testing-library/react-native/pure";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearCurrentActivityForTest,
  getCurrentActivityContext,
  subscribeCurrentActivity,
  type ActivityContributionV1,
  type ActivitySourceInput,
} from "@noquitlingo/shared/current-activity";

let focused = false;
vi.mock("expo-router", () => ({
  useFocusEffect: (effect: () => void | (() => void)) => {
    React.useEffect(() => {
      if (focused) return effect();
    }, [effect, focused]);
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
const input: ActivitySourceInput = {
  contribution,
  role: "primary",
  attention: "focused",
  signature: "review:0",
};

function Harness({
  ownerId = "mobile:test",
  value = input,
}: {
  ownerId?: string | null;
  value?: ActivitySourceInput;
}) {
  useFocusedActivitySource(ownerId, value);
  return null;
}

const primary = () => getCurrentActivityContext().ongoing.primary;

describe("useFocusedActivitySource", () => {
  beforeEach(() => {
    clearCurrentActivityForTest();
    focused = false;
  });
  afterEach(cleanup);

  it("registers only while focused and removes immediately on blur", () => {
    const screen = render(<Harness />);
    expect(primary()).toBeUndefined();
    focused = true;
    screen.rerender(<Harness />);
    expect(primary()?.source.sourceId).toBe("mobile:test");
    focused = false;
    screen.rerender(<Harness />);
    expect(primary()).toBeUndefined();
  });

  it("leaves a preloaded reader unpublished until it takes ownership", () => {
    focused = true;
    const screen = render(<Harness ownerId={null} />);
    expect(primary()).toBeUndefined();
    screen.rerender(<Harness />);
    expect(primary()?.source.sourceId).toBe("mobile:test");
  });

  it("lets the store dedupe fresh input objects with the same signature", () => {
    focused = true;
    const screen = render(<Harness />);
    const listener = vi.fn();
    const unsubscribe = subscribeCurrentActivity(listener);
    try {
      screen.rerender(<Harness value={{ ...input }} />);
      expect(listener).not.toHaveBeenCalled();
      expect(primary()?.source.sourceId).toBe("mobile:test");
    } finally {
      unsubscribe();
    }
  });

  it("publishes an update without a transient empty source", () => {
    focused = true;
    const screen = render(<Harness />);
    const observed: (string | undefined)[] = [];
    const unsubscribe = subscribeCurrentActivity(() => {
      observed.push(primary()?.source.sourceId);
    });
    try {
      screen.rerender(
        <Harness
          value={{
            ...input,
            signature: "review:1",
            contribution: { ...contribution, title: "Next review" },
          }}
        />,
      );
      expect(observed).toEqual(["mobile:test"]);
      screen.rerender(<Harness value={null} />);
      expect(primary()).toBeUndefined();
    } finally {
      unsubscribe();
    }
  });

  it("keeps blurred updates private and uses the latest input on refocus", () => {
    const screen = render(<Harness />);
    screen.rerender(<Harness value={null} />);
    focused = true;
    screen.rerender(<Harness value={null} />);
    expect(primary()).toBeUndefined();
    screen.rerender(<Harness />);
    expect(primary()?.source.sourceId).toBe("mobile:test");
    screen.unmount();
    expect(primary()).toBeUndefined();
  });

  it("cleans up the previous owner when ownership changes", () => {
    focused = true;
    const screen = render(<Harness />);
    screen.rerender(
      <Harness
        ownerId="mobile:next"
        value={{
          ...input,
          contribution: { ...contribution, id: "mobile:next" },
        }}
      />,
    );
    expect(primary()?.source.sourceId).toBe("mobile:next");
    screen.unmount();
    expect(primary()).toBeUndefined();
  });
});
