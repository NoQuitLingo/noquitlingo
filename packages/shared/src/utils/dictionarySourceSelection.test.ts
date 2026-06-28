import { describe, expect, it } from "vitest";

import {
  normalizeDictionarySourceSelection,
  resolveDictionarySourceSelection,
  toggleDictionarySourceSelection,
} from "./dictionarySourceSelection";

const readySources = ["local_collins", "local_ldoce", "free_ecdict"];

describe("dictionary source selection", () => {
  it("drops unavailable sources and preserves configured order", () => {
    expect(
      normalizeDictionarySourceSelection(
        ["free_ecdict", "missing", "local_collins"],
        readySources,
      ),
    ).toEqual(["free_ecdict", "local_collins"]);
  });

  it("uses the fallback order when no explicit source is configured", () => {
    expect(resolveDictionarySourceSelection([], readySources, ["free_ecdict"])).toEqual([
      "free_ecdict",
    ]);
  });

  it("reactivates a source at its previous ordered position", () => {
    const preferredOrder = ["free_ecdict", "local_collins", "local_ldoce"];
    const disabled = toggleDictionarySourceSelection(
      preferredOrder,
      readySources,
      "local_collins",
      preferredOrder,
    );

    expect(disabled).toEqual(["free_ecdict", "local_ldoce"]);
    expect(
      toggleDictionarySourceSelection(
        disabled,
        readySources,
        "local_collins",
        preferredOrder,
      ),
    ).toEqual(preferredOrder);
  });

  it("appends a reactivated source when no previous order contains it", () => {
    expect(
      toggleDictionarySourceSelection(
        ["free_ecdict", "local_ldoce"],
        readySources,
        "local_collins",
      ),
    ).toEqual(["free_ecdict", "local_ldoce", "local_collins"]);
  });
});
