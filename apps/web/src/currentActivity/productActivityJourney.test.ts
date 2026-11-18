import { describe, expect, it } from "vitest";
import { resolveProductActivityJourney } from "./productActivityJourney";

describe("Device Dictionaries route activity", () => {
  it("classifies the device-only page without inventing a settings detail owner", () => {
    const journey = resolveProductActivityJourney(
      "/settings/device-dictionaries",
    );
    expect(journey).toMatchObject({
      domain: "settings",
      definition: { id: "settings.device_dictionaries" },
      contribution: {
        activity: "configuring",
        state: {
          type: "generic",
          kind: "journey",
          data: { journey: "manage_device_dictionaries" },
        },
      },
    });
    expect(journey?.definition.detailSourceId).toBeUndefined();
  });
});
