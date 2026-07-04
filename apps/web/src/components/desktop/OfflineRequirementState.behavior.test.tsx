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
      title: "Local adapter not ready yet",
      description:
        "A provider is configured, but voice practice still needs a local domain adapter before it can run in Local-Only mode.",
    };

    render(
      <MemoryRouter>
        <OfflineRequirementState capability={capability} />
      </MemoryRouter>,
    );

    expect(
      screen.getByRole("heading", { name: "Local adapter not ready yet" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: "Provider status" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Voice")).toBeInTheDocument();
    expect(screen.getByText("Remote endpoint configured")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Requires network and may send selected content outside this device when invoked.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute(
      "href",
      "/nav",
    );
    expect(screen.queryByText("Local workspace")).not.toBeInTheDocument();
  });
});
