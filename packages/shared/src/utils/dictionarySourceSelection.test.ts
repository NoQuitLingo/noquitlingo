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

  it("defaults to English packages while keeping translated and synthetic sources explicitly selectable", () => {
    const sources = [
      {
        source_id: "free_ecdict",
        kind: "free",
        status: "ready",
        capabilities: ["entry"],
        translation_languages: [],
      },
      {
        source_id: "free_ecdict_zh",
        kind: "free",
        status: "ready",
        capabilities: ["entry"],
        translation_languages: ["zh"],
      },
      {
        source_id: "free_opengloss_en",
        kind: "free",
        status: "ready",
        capabilities: ["entry"],
        is_synthetic: true,
      },
    ];
    expect(getDefaultDictionarySourceIds(sources)).toEqual(["free_ecdict"]);
    expect(
      resolveDictionarySourceSelection(
        ["free_ecdict_zh", "free_opengloss_en"],
        sources.map((source) => source.source_id),
        getDefaultDictionarySourceIds(sources),
      ),
    ).toEqual(["free_ecdict_zh", "free_opengloss_en"]);
    expect(
      getDefaultDictionarySourceIds([
        {
          source_id: "local_ldoce",
          kind: "local",
          status: "ready",
          capabilities: ["entry"],
          translation_languages: ["zh"],
        },
      ]),
    ).toEqual(["local_ldoce"]);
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
    expect(
      resolveDictionarySourceSelection(undefined, readySources, [
        "free_ecdict",
      ]),
    ).toEqual(["free_ecdict"]);
  });

  it("keeps explicit empty or unavailable selections empty and can disable the last source", () => {
    expect(resolveDictionarySourceSelection([], readySources)).toEqual([]);
    expect(resolveDictionarySourceSelection(["missing"], readySources)).toEqual(
      [],
    );
    expect(
      toggleDictionarySourceSelection(
        ["free_ecdict"],
        readySources,
        "free_ecdict",
      ),
    ).toEqual([]);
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
