import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import type { DictionarySourceSummary } from "@lumoralingo/api";

import { DictionarySourceSettingsSection } from "./DictionarySourceSettingsSection";

jest.mock("lucide-react-native", () => ({
  ArrowDown: () => null,
  ArrowUp: () => null,
  BookOpen: () => null,
  Check: () => null,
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

function hasStyleValue(node: unknown, property: string, value: unknown): boolean {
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
    const { toJSON } = render(
      <DictionarySourceSettingsSection
        dictionaryMessage=""
        dictionarySources={dictionarySources}
        enabledDictionarySourceIds={["free_ecdict"]}
        onSetEnabledDictionarySourceIds={jest.fn()}
      />,
    );

    expect(screen.queryByText("Querying")).toBeNull();
    expect(screen.queryByText("1 of 3")).toBeNull();
    expect(hasStyleValue(toJSON(), "minHeight", 20)).toBe(false);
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
