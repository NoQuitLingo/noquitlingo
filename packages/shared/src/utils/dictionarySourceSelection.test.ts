import { describe, expect, it } from "vitest";

import {
  getDefaultDictionarySourceIds,
  normalizeDictionarySourceSelection,
  resolveDictionarySourceSelection,
  toggleDictionarySourceSelection,
} from "./dictionarySourceSelection";

const readySources = ["local_collins", "local_ldoce", "free_ecdict"];

describe("dictionary source selection", () => {
  it("defaults to ready free or redistributable sources before local-only sources", () => {
    expect(
      getDefaultDictionarySourceIds([
        {
          source_id: "local_collins",
          display_name: "Local Collins",
          kind: "local",
          capabilities: ["entry"],
          status: "ready",
          license: { redistributable: false },
        },
        {
          source_id: "free_ecdict",
          display_name: "Free ECDICT",
          kind: "free",
          capabilities: ["entry"],
          status: "ready",
        },
        {
          source_id: "free_wiktextract_en",
          display_name: "Free Wiktextract EN",
          kind: "local",
          capabilities: ["entry"],
          status: "ready",
          license: { redistributable: true },
        },
        {
          source_id: "free_not_ready",
          display_name: "Free Not Ready",
          kind: "free",
          capabilities: ["entry"],
          status: "building",
        },
      ]),
    ).toEqual(["free_ecdict", "free_wiktextract_en"]);
  });

  it("defaults to all ready entry sources when no free source is available", () => {
    expect(
      getDefaultDictionarySourceIds([
        {
          source_id: "local_collins",
          display_name: "Local Collins",
          kind: "local",
          capabilities: ["entry"],
          status: "ready",
        },
        {
          source_id: "local_ldoce",
          display_name: "Local LDOCE",
          kind: "local",
          capabilities: ["entry"],
          status: "ready",
        },
      ]),
    ).toEqual(["local_collins", "local_ldoce"]);
  });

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
