import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import type { DictionarySourceSummary } from "@lumoralingo/api";

import { DictionarySourceSettingsSection } from "./DictionarySourceSettingsSection";

const mockIconRenderCounts = {
  bookOpen: 0,
  check: 0,
  gripVertical: 0,
};

jest.mock("lucide-react-native", () => ({
  BookOpen: () => {
    mockIconRenderCounts.bookOpen += 1;
    return null;
  },
  Check: () => {
    mockIconRenderCounts.check += 1;
    return null;
  },
  GripVertical: () => {
    mockIconRenderCounts.gripVertical += 1;
    return null;
  },
}));

jest.mock("react-native-sortables");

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

describe("DictionarySourceSettingsSection", () => {
  it("allows the last source to be disabled and persists explicit emptiness on unmount", () => {
    const save = jest.fn();
    const { unmount } = render(
      <DictionarySourceSettingsSection
        dictionaryMessage=""
        dictionarySources={dictionarySources}
        enabledDictionarySourceIds={["free_ecdict"]}
        onSetEnabledDictionarySourceIds={save}
      />,
    );
    fireEvent.press(screen.getByLabelText("Free ECDICT dictionary source"));
    expect(
      screen.getByLabelText("Free ECDICT dictionary source").props
        .accessibilityState.checked,
    ).toBe(false);
    unmount();
    expect(save).toHaveBeenCalledWith([]);
  });
  beforeEach(() => {
    jest.useFakeTimers();
    mockIconRenderCounts.bookOpen = 0;
    mockIconRenderCounts.check = 0;
    mockIconRenderCounts.gripVertical = 0;
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("shows the shared unavailable message when no dictionary can be used", () => {
    render(
      <DictionarySourceSettingsSection
        dictionaryMessage="Network request failed"
        dictionaryRuntimeState="unavailable"
        dictionarySources={[]}
        enabledDictionarySourceIds={[]}
        onSetEnabledDictionarySourceIds={jest.fn()}
      />,
    );

    expect(screen.getByText("No dictionary is available")).toBeOnTheScreen();
    expect(
      screen.getByText(
        "Configure a dictionary to look up definitions, examples, and pronunciation.",
      ),
    ).toBeOnTheScreen();
    expect(screen.queryByText("Network request failed")).toBeNull();
  });

  it("saves dictionary sources in the order selected with reorder actions", async () => {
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

    fireEvent(
      screen.getByLabelText("Reorder Local Collins dictionary source"),
      "accessibilityAction",
      { nativeEvent: { actionName: "decrement" } },
    );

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

  it("renders dictionary sources with reorder handles", () => {
    render(
      <DictionarySourceSettingsSection
        dictionaryMessage=""
        dictionarySources={dictionarySources}
        enabledDictionarySourceIds={[
          "free_ecdict",
          "local_collins",
          "local_ldoce",
        ]}
        onSetEnabledDictionarySourceIds={jest.fn()}
      />,
    );

    expect(
      screen.getByLabelText("Reorder Local Collins dictionary source"),
    ).toBeTruthy();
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

    expect(screen.queryByLabelText("Move Local Collins down")).toBeNull();
    expect(
      screen.getByLabelText("Reorder Local Collins dictionary source").props
        .accessibilityActions,
    ).toEqual([
      { label: "Move up", name: "decrement" },
      { label: "Move down", name: "increment" },
    ]);

    await act(async () => {
      jest.advanceTimersByTime(800);
      await Promise.resolve();
      await Promise.resolve();
    });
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

    fireEvent(
      screen.getByLabelText("Reorder Local Collins dictionary source"),
      "accessibilityAction",
      { nativeEvent: { actionName: "decrement" } },
    );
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
