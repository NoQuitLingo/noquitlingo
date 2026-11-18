import { describe, expect, it } from "vitest";
import {
  normalizeDictionarySourceSelection,
  resolveDictionarySourceSelection,
  setDictionarySourceSelectionEnabled,
  toggleDictionarySourceSelection,
} from "./dictionarySourceSelection";

const readySources = ["local_collins", "local_ldoce", "free_ecdict"];

describe("dictionary source selection", () => {
  it("uses every ready source when no explicit source is configured", () => {
    expect(resolveDictionarySourceSelection(undefined, readySources)).toEqual(
      readySources,
    );
  });

  it("drops unavailable sources and preserves configured order", () => {
    expect(
      normalizeDictionarySourceSelection(
        ["free_ecdict", "missing", "local_collins"],
        readySources,
      ),
    ).toEqual(["free_ecdict", "local_collins"]);
  });

  it("keeps previous toggles when enabling sources in a rapid sequence", () => {
    const first = toggleDictionarySourceSelection(
      ["local_collins"],
      readySources,
      "local_ldoce",
    );
    const second = toggleDictionarySourceSelection(
      first,
      readySources,
      "free_ecdict",
    );

    expect(second).toEqual(readySources);
  });

  it("returns a double tap on the same source to the original off state", () => {
    const first = toggleDictionarySourceSelection(
      ["local_collins"],
      readySources,
      "free_ecdict",
    );
    const second = toggleDictionarySourceSelection(
      first,
      readySources,
      "free_ecdict",
    );

    expect(second).toEqual(["local_collins"]);
  });

  it("sets a source to the explicit native switch value", () => {
    const enabled = setDictionarySourceSelectionEnabled(
      ["local_collins"],
      readySources,
      "free_ecdict",
      true,
    );
    const disabled = setDictionarySourceSelectionEnabled(
      enabled,
      readySources,
      "free_ecdict",
      false,
    );

    expect(enabled).toEqual(["local_collins", "free_ecdict"]);
    expect(disabled).toEqual(["local_collins"]);
  });

  it("allows an explicit empty selection instead of re-enabling defaults", () => {
    expect(
      toggleDictionarySourceSelection(
        ["local_collins"],
        readySources,
        "local_collins",
      ),
    ).toEqual([]);
    expect(resolveDictionarySourceSelection([], readySources)).toEqual([]);
  });
});
