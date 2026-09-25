import { afterEach, describe, expect, it } from "vitest";
import { useSettingsStore } from "@lumoralingo/store";

const originalStorage = useSettingsStore.persist.getOptions().storage;
afterEach(() => {
  useSettingsStore.persist.setOptions({ storage: originalStorage });
});

describe("device Beta preference persistence", () => {
  it.each([true, false, "true", null, undefined])(
    "restores and normalizes %s",
    async (value) => {
      let saved = { state: { betaFeaturesEnabled: value }, version: 1 };
      useSettingsStore.persist.setOptions({
        storage: {
          getItem: async () => saved as never,
          setItem: async (_key, snapshot) => {
            saved = snapshot as typeof saved;
          },
          removeItem: async () => {},
        },
      });
      await useSettingsStore.persist.rehydrate();
      expect(useSettingsStore.getState().betaFeaturesEnabled).toBe(
        value === true,
      );
      useSettingsStore.getState().setBetaFeaturesEnabled(true);
      await Promise.resolve();
      await useSettingsStore.persist.rehydrate();
      expect(useSettingsStore.getState().betaFeaturesEnabled).toBe(true);
      useSettingsStore.getState().setBetaFeaturesEnabled(false);
      await Promise.resolve();
      await useSettingsStore.persist.rehydrate();
      expect(useSettingsStore.getState().betaFeaturesEnabled).toBe(false);
    },
  );
});
