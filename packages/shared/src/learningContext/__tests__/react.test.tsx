import React, { StrictMode } from "react";
// @ts-expect-error react-test-renderer types are not installed in this workspace.
import { act, create } from "react-test-renderer";
import { beforeEach, describe, expect, it } from "vitest";

import {
  clearLearningContextForTest,
  getLearningContextSnapshot,
} from "../store";
import {
  useLearningContextSnapshot,
  useLearningContextSource,
} from "../react";
import type { LearningContextSurface } from "../types";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const surface: LearningContextSurface = {
  id: "web:reading",
  platform: "web",
  kind: "reading",
  title: "Article",
  priority: 10,
  updatedAt: "2026-06-28T00:00:00.000Z",
  focus: {
    type: "reading",
    sentences: [{ index: 0, text: "Sentence." }],
  },
};

function SourceHarness({ enabled = true }: { enabled?: boolean }) {
  useLearningContextSource(
    "web:reading",
    enabled
      ? {
          surface,
          role: "primary",
          attention: "focused",
          signature: "reading:1",
        }
      : null,
  );
  return null;
}

function SnapshotHarness({ onValue }: { onValue: (count: number) => void }) {
  const snapshot = useLearningContextSnapshot();
  onValue(snapshot.surfaces.length);
  return null;
}

describe("learningContext react hooks", () => {
  beforeEach(() => {
    clearLearningContextForTest();
  });

  it("registers on mount and cleans up on unmount", () => {
    let tree: ReturnType<typeof create> | null = null;

    act(() => {
      tree = create(<SourceHarness />);
    });

    expect(getLearningContextSnapshot().activeSurface?.id).toBe("web:reading");

    act(() => {
      tree?.unmount();
    });

    expect(getLearningContextSnapshot().surfaces).toHaveLength(0);
  });

  it("subscribes to snapshot updates", () => {
    const values: number[] = [];
    let tree: ReturnType<typeof create> | null = null;

    act(() => {
      tree = create(
        <>
          <SnapshotHarness onValue={(count) => values.push(count)} />
          <SourceHarness />
        </>,
      );
    });

    expect(values).toContain(0);
    expect(values).toContain(1);

    act(() => {
      tree?.unmount();
    });
  });

  it("survives StrictMode double effects without duplicate sources", () => {
    let tree: ReturnType<typeof create> | null = null;

    act(() => {
      tree = create(
        <StrictMode>
          <SourceHarness />
        </StrictMode>,
      );
    });

    expect(getLearningContextSnapshot().surfaces).toHaveLength(1);

    act(() => {
      tree?.unmount();
    });

    expect(getLearningContextSnapshot().surfaces).toHaveLength(0);
  });
});
