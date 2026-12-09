import { act, render } from "@testing-library/react-native/pure";
import { StyleSheet } from "react-native";
import { describe, expect, it, vi } from "vitest";

import {
  ApplyingCollections,
  ComicsPrompt,
  ComicsPreview,
  ComicsNewItems,
  AudioPrompt,
  AudioPreview,
  AudioNewItems,
  InitialPrompt,
  InitialTrigger,
} from "./LibraryCollectionOrganizer.stories";

type CapturedSurfaceProps = {
  sourceType?: string;
  actions: {
    close: () => void;
    open: () => void;
  };
  state: {
    phase: string;
    title?: string;
    preview?: { source_id: string };
  };
};

const surfaceCapture = vi.hoisted(() => ({
  current: null as CapturedSurfaceProps | null,
}));

vi.mock(
  "../../features/sources/screens/LibraryCollectionOrganizerSurface",
  () => ({
    LibraryCollectionOrganizerSurface: (props: CapturedSurfaceProps) => {
      surfaceCapture.current = props;
      return null;
    },
  }),
);

describe("LibraryCollectionOrganizer Storybook stories", () => {
  it.each([
    [ComicsPrompt, "visual-reading", "Comics", "prompt"],
    [ComicsPreview, "visual-reading", "Comics", "initial-preview"],
    [ComicsNewItems, "visual-reading", "Update collections", "pending-preview"],
    [AudioPrompt, "audiobook", "Audio", "prompt"],
    [AudioPreview, "audiobook", "Audio", "initial-preview"],
    [AudioNewItems, "audiobook", "Update collections", "pending-preview"],
  ] as const)(
    "renders the matching source presentation %#",
    (story, sourceType, label, phase) => {
      render(story.render());
      expect(surfaceCapture.current?.sourceType).toBe(sourceType);
      expect(surfaceCapture.current?.state.phase).toBe(phase);
      expect(surfaceCapture.current?.state.title).toContain(label);
      if (phase !== "prompt")
        expect(surfaceCapture.current?.state.preview?.source_id).toBe(
          `builtin:${sourceType}:local`,
        );
      act(() => {
        surfaceCapture.current?.actions.close();
      });
      expect(surfaceCapture.current?.state.phase).toBe("closed");
      act(() => {
        surfaceCapture.current?.actions.open();
      });
      expect(surfaceCapture.current?.state.phase).toBe(phase);
    },
  );

  it("keeps the trigger below the Storybook tools overlay", () => {
    const rendered = render(InitialTrigger.render());

    const frame = rendered.getByTestId(
      "library-collection-organizer-story-frame",
    );
    expect(
      StyleSheet.flatten(frame.props.style).paddingTop,
    ).toBeGreaterThanOrEqual(64);
  });

  it("lets an open organizer story dismiss back to its trigger", () => {
    render(InitialPrompt.render());

    expect(surfaceCapture.current?.state.phase).toBe("prompt");

    act(() => {
      surfaceCapture.current?.actions.close();
    });

    expect(surfaceCapture.current?.state.phase).toBe("closed");
  });

  it("lets a closed trigger open and dismiss its review state", () => {
    render(InitialTrigger.render());

    expect(surfaceCapture.current?.state.phase).toBe("closed");

    act(() => {
      surfaceCapture.current?.actions.open();
    });
    expect(surfaceCapture.current?.state.phase).toBe("prompt");

    act(() => {
      surfaceCapture.current?.actions.close();
    });
    expect(surfaceCapture.current?.state.phase).toBe("closed");
  });

  it("settles the locked applying story into a dismissible preview", () => {
    vi.useFakeTimers();
    try {
      render(ApplyingCollections.render());

      expect(surfaceCapture.current?.state.phase).toBe("applying");

      act(() => {
        vi.advanceTimersByTime(10_000);
      });
      expect(surfaceCapture.current?.state.phase).toBe("initial-preview");

      act(() => {
        surfaceCapture.current?.actions.close();
      });
      expect(surfaceCapture.current?.state.phase).toBe("closed");
    } finally {
      vi.useRealTimers();
    }
  });
});
