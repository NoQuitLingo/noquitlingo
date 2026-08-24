import { describe, expect, it } from "vitest";

import { resolveDesktopRuntimeContextInput } from "../desktopRuntimeContext";

describe("Desktop runtime Context", () => {
  it("captures startup and first-run setup without exposing configured origins", () => {
    expect(
      resolveDesktopRuntimeContextInput({
        isDesktop: true,
        loading: true,
        runtimeMode: "unset",
        cloudChoiceAvailable: false,
      }),
    ).toMatchObject({
      ownerId: "web:desktop-runtime",
      data: { phase: "loading_runtime" },
    });

    expect(
      resolveDesktopRuntimeContextInput({
        isDesktop: true,
        loading: false,
        runtimeMode: "unset",
        cloudChoiceAvailable: true,
      }),
    ).toMatchObject({
      ownerId: "web:desktop-runtime",
      data: {
        phase: "choose_data_location",
        availableChoices: ["cloud", "local-only", "self-hosted"],
      },
    });
  });

  it("leaves active product routes once runtime setup is complete", () => {
    expect(
      resolveDesktopRuntimeContextInput({
        isDesktop: true,
        loading: false,
        runtimeMode: "local-only",
        cloudChoiceAvailable: false,
      }),
    ).toBeNull();
  });
});
