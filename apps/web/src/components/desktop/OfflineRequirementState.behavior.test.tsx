import { message } from "@lumoralingo/i18n";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";

import OfflineRequirementState from "./OfflineRequirementState";
import type { FeatureCapability } from "../../utils/offlineCapabilities";

describe("OfflineRequirementState", () => {
  it("shows configured remote provider status without treating the route as local-ready", () => {
    const capability: FeatureCapability = {
      featureId: "voice_practice",
      state: "not_supported_yet",
      dataSource: "unavailable",
      canRead: false,
      canWrite: false,
      canQueueMutation: false,
      requiresNetwork: false,
      requiresCloudAuth: false,
      requiresConfiguredProvider: false,
      supportsMobileContract: true,
      providerDomains: ["voice"],
      providerStatus: [
        {
          domain: "voice",
          mode: "remote",
          configured: true,
          provider: "custom-voice",
          endpointUrl: "https://voice.example.test",
          requiresNetwork: true,
          sendsContentOffDevice: true,
        },
      ],
      titleDescriptor: message("desktop:offline.pendingTitle"),
      descriptionDescriptor: message("desktop:offline.routes.voicePending"),
    };

    render(
      <MemoryRouter>
        <OfflineRequirementState capability={capability} />
      </MemoryRouter>,
    );

    expect(
      screen.getByRole("heading", {
        name: "Not available in device-only mode",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: "Service status" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Voice")).toBeInTheDocument();
    expect(screen.getByText("Connected service")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Uses an internet connection and may send only the content you choose to the configured service.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute(
      "href",
      "/nav",
    );
    expect(screen.queryByText("Local workspace")).not.toBeInTheDocument();
  });
});
