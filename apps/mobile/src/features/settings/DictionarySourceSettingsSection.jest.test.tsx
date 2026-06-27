import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import type { DictionarySourceSummary } from "@lumoralingo/api";

import { DictionarySourceSettingsSection } from "./DictionarySourceSettingsSection";

jest.mock("lucide-react-native", () => ({
  ArrowDown: () => null,
  ArrowUp: () => null,
  BookOpen: () => null,
  Check: () => null,
  RefreshCw: () => null,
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

describe("DictionarySourceSettingsSection", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("saves dictionary sources in the order selected with move controls", async () => {
    const onSetEnabledDictionarySourceIds = jest.fn();
    render(
      <DictionarySourceSettingsSection
        dictionaryBusy={false}
        dictionaryMessage=""
        dictionarySources={dictionarySources}
        enabledDictionarySourceIds={[
          "free_ecdict",
          "local_collins",
          "local_ldoce",
        ]}
        onRefreshDictionarySources={jest.fn()}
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
});
