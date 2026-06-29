import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import type { DictionarySourceSummary } from "@lumoralingo/api";

import { DictionarySourceSettingsSection } from "./DictionarySourceSettingsSection";

const mockIconRenderCounts = {
  arrowDown: 0,
  arrowUp: 0,
  bookOpen: 0,
  check: 0,
};

jest.mock("lucide-react-native", () => ({
  ArrowDown: () => {
    mockIconRenderCounts.arrowDown += 1;
    return null;
  },
  ArrowUp: () => {
    mockIconRenderCounts.arrowUp += 1;
    return null;
  },
  BookOpen: () => {
    mockIconRenderCounts.bookOpen += 1;
    return null;
  },
  Check: () => {
    mockIconRenderCounts.check += 1;
    return null;
  },
}));

const dictionarySources: DictionarySourceSummary[] = [
  {
    source_id: "local_collins",
    display_name: "Local Collins",
    kind: "local",
    format: "legacy-sqlite-structured",
    capabilities: ["entry"],
    status: "ready",
    entry_count: 10,
    artifact_version: 1,
    license: { redistributable: false },
  },
  {
    source_id: "local_ldoce",
    display_name: "Local LDOCE",
    kind: "local",
    format: "legacy-sqlite-structured",
    capabilities: ["entry"],
    status: "ready",
    entry_count: 10,
    artifact_version: 1,
    license: { redistributable: false },
  },
  {
    source_id: "free_ecdict",
    display_name: "Free ECDICT",
    kind: "free",
    format: "ecdict",
    capabilities: ["entry"],
    status: "ready",
    entry_count: 10,
    artifact_version: 1,
    license: { redistributable: true },
  },
];

function hasStyleValue(
  node: unknown,
  property: string,
  value: unknown,
): boolean {
  if (!node || typeof node !== "object") return false;
  const candidate = node as {
    props?: { style?: unknown };
    children?: unknown[];
  };
  const styles = Array.isArray(candidate.props?.style)
    ? candidate.props.style
    : [candidate.props?.style];
  if (
    styles.some(
      (style) =>
        style &&
        typeof style === "object" &&
        (style as Record<string, unknown>)[property] === value,
    )
  ) {
    return true;
  }
  return Array.isArray(candidate.children)
    ? candidate.children.some((child) => hasStyleValue(child, property, value))
    : false;
}

function getStyleValue(node: unknown, property: string): unknown {
  if (!node || typeof node !== "object") return undefined;
  const candidate = node as {
    props?: { style?: unknown };
  };
  const styles = Array.isArray(candidate.props?.style)
    ? candidate.props.style
    : [candidate.props?.style];
  const style = styles.find(
    (entry) =>
      entry &&
      typeof entry === "object" &&
      property in (entry as Record<string, unknown>),
  );
  return style && typeof style === "object"
    ? (style as Record<string, unknown>)[property]
    : undefined;
}

describe("DictionarySourceSettingsSection", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockIconRenderCounts.arrowDown = 0;
    mockIconRenderCounts.arrowUp = 0;
    mockIconRenderCounts.bookOpen = 0;
    mockIconRenderCounts.check = 0;
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("saves dictionary sources in the order selected with move controls", async () => {
    const onSetEnabledDictionarySourceIds = jest.fn();
    render(
      <DictionarySourceSettingsSection
        dictionaryMessage=""
        dictionarySources={dictionarySources}
        enabledDictionarySourceIds={[
          "free_ecdict",
          "local_collins",
          "local_ldoce",
        ]}
        onSetEnabledDictionarySourceIds={onSetEnabledDictionarySourceIds}
      />,
    );

    fireEvent.press(screen.getByLabelText("Move Local Collins up"));

    await act(async () => {
      jest.advanceTimersByTime(800);
      await Promise.resolve();
    });

    expect(onSetEnabledDictionarySourceIds).toHaveBeenCalledWith([
      "local_collins",
      "free_ecdict",
      "local_ldoce",
    ]);
  });

  it("does not show the dictionary count or refresh control", () => {
    render(
      <DictionarySourceSettingsSection
        dictionaryMessage=""
        dictionarySources={dictionarySources}
        enabledDictionarySourceIds={["free_ecdict"]}
        onSetEnabledDictionarySourceIds={jest.fn()}
      />,
    );

    expect(screen.queryByText("Querying")).toBeNull();
    expect(screen.queryByText("1 of 3")).toBeNull();
  });

  it("does not show autosave status text while saving dictionary changes", async () => {
    function Host() {
      const [enabledDictionarySourceIds, setEnabledDictionarySourceIds] =
        React.useState(["free_ecdict", "local_collins", "local_ldoce"]);

      return (
        <DictionarySourceSettingsSection
          dictionaryMessage=""
          dictionarySources={dictionarySources}
          enabledDictionarySourceIds={enabledDictionarySourceIds}
          onSetEnabledDictionarySourceIds={(sourceIds) => {
            setEnabledDictionarySourceIds(sourceIds);
          }}
        />
      );
    }

    render(<Host />);

    fireEvent.press(screen.getByLabelText("Local Collins dictionary source"));

    expect(screen.queryByText("Auto-saving shortly...")).toBeNull();
    expect(screen.queryByText("Saving dictionary sources...")).toBeNull();
    expect(screen.queryByText("Dictionary source changes pending.")).toBeNull();

    await act(async () => {
      jest.advanceTimersByTime(800);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.queryByText("Auto-saving shortly...")).toBeNull();
    expect(screen.queryByText("Saving dictionary sources...")).toBeNull();
    expect(screen.queryByText("Dictionary source changes pending.")).toBeNull();
  });

  it("does not re-render order icons when autosave status clears", async () => {
    function Host() {
      const [enabledDictionarySourceIds, setEnabledDictionarySourceIds] =
        React.useState(["free_ecdict", "local_collins", "local_ldoce"]);

      return (
        <DictionarySourceSettingsSection
          dictionaryMessage=""
          dictionarySources={dictionarySources}
          enabledDictionarySourceIds={enabledDictionarySourceIds}
          onSetEnabledDictionarySourceIds={(sourceIds) => {
            setEnabledDictionarySourceIds(sourceIds);
          }}
        />
      );
    }

    render(<Host />);

    fireEvent.press(screen.getByLabelText("Local Collins dictionary source"));
    mockIconRenderCounts.arrowDown = 0;
    mockIconRenderCounts.arrowUp = 0;

    await act(async () => {
      jest.advanceTimersByTime(800);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockIconRenderCounts.arrowDown).toBe(0);
    expect(mockIconRenderCounts.arrowUp).toBe(0);
  });

  it("does not use native disabled state when the previous row becomes last", async () => {
    function Host() {
      const [enabledDictionarySourceIds, setEnabledDictionarySourceIds] =
        React.useState(["free_ecdict", "local_collins", "local_ldoce"]);

      return (
        <DictionarySourceSettingsSection
          dictionaryMessage=""
          dictionarySources={dictionarySources}
          enabledDictionarySourceIds={enabledDictionarySourceIds}
          onSetEnabledDictionarySourceIds={(sourceIds) => {
            setEnabledDictionarySourceIds(sourceIds);
          }}
        />
      );
    }

    render(<Host />);

    fireEvent.press(screen.getByLabelText("Local LDOCE dictionary source"));

    const previousRowMoveDown = screen.getByLabelText(
      "Move Local Collins down",
    );
    expect(previousRowMoveDown.props.disabled).toBeUndefined();
    expect(previousRowMoveDown.props.accessibilityState).toEqual({
      disabled: true,
    });
    expect(getStyleValue(previousRowMoveDown, "opacity")).toBeUndefined();

    mockIconRenderCounts.arrowDown = 0;
    mockIconRenderCounts.arrowUp = 0;

    await act(async () => {
      jest.advanceTimersByTime(800);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockIconRenderCounts.arrowDown).toBe(0);
    expect(mockIconRenderCounts.arrowUp).toBe(0);
  });

  it("reactivates a dictionary at its previous custom position", async () => {
    const onSetEnabledDictionarySourceIds = jest.fn();
    render(
      <DictionarySourceSettingsSection
        dictionaryMessage=""
        dictionarySources={dictionarySources}
        enabledDictionarySourceIds={[
          "free_ecdict",
          "local_collins",
          "local_ldoce",
        ]}
        onSetEnabledDictionarySourceIds={onSetEnabledDictionarySourceIds}
      />,
    );

    fireEvent.press(screen.getByLabelText("Move Local Collins up"));
    fireEvent.press(screen.getByLabelText("Local Collins dictionary source"));
    fireEvent.press(screen.getByLabelText("Local Collins dictionary source"));

    await act(async () => {
      jest.advanceTimersByTime(800);
      await Promise.resolve();
    });

    expect(onSetEnabledDictionarySourceIds).toHaveBeenLastCalledWith([
      "local_collins",
      "free_ecdict",
      "local_ldoce",
    ]);
  });
});
