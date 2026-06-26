import React from "react";
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const sharedMocks = vi.hoisted(() => ({
  useWordExplainer: vi.fn(() => ({ ready: true })),
}));

const globalStateMocks = vi.hoisted(() => ({
  settings: {
    enabledDictionarySourceIds: ["free_ecdict", "free_wiktextract_en"],
  },
}));

vi.mock("@lumoralingo/shared", () => ({
  useWordExplainer: sharedMocks.useWordExplainer,
}));

vi.mock("../context/GlobalContext", () => ({
  useGlobalState: () => ({
    state: {
      settings: globalStateMocks.settings,
    },
  }),
}));

import { useWordExplainer } from "./useWordExplainer";

function Harness({
  options = {},
}: {
  options?: Parameters<typeof useWordExplainer>[0];
}) {
  useWordExplainer(options);
  return null;
}

describe("web useWordExplainer", () => {
  beforeEach(() => {
    sharedMocks.useWordExplainer.mockClear();
    globalStateMocks.settings = {
      enabledDictionarySourceIds: ["free_ecdict", "free_wiktextract_en"],
    };
  });

  it("injects enabled dictionary sources from web settings", () => {
    render(<Harness options={{ logLookups: false }} />);

    expect(sharedMocks.useWordExplainer).toHaveBeenCalledWith(
      expect.objectContaining({
        logLookups: false,
        dictionarySourceIds: ["free_ecdict", "free_wiktextract_en"],
      }),
    );
  });

  it("keeps explicitly supplied dictionary sources", () => {
    render(
      <Harness
        options={{
          dictionarySourceIds: ["custom_dictionary"],
        }}
      />,
    );

    expect(sharedMocks.useWordExplainer).toHaveBeenCalledWith(
      expect.objectContaining({
        dictionarySourceIds: ["custom_dictionary"],
      }),
    );
  });
});
