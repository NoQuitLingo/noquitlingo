import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import ProtectedRoute from "./ProtectedRoute";

const mocks = vi.hoisted(() => ({
  auth: {
    isAuthenticated: false,
    loading: false,
  },
  desktopRuntime: {
    isDesktop: true,
    loading: false,
    desktopRuntimeMode: "local-only" as const,
    localProfile: {
      localProfileId: "local-profile-1",
      displayName: "Local Profile",
    },
    settings: {},
  },
}));

vi.mock("../context/AuthContext", () => ({
  useAuth: () => mocks.auth,
}));

vi.mock("../context/DesktopRuntimeContext", () => ({
  useDesktopRuntime: () => mocks.desktopRuntime,
}));

describe("ProtectedRoute Local-Only behavior", () => {
  beforeEach(() => {
    mocks.auth.isAuthenticated = true;
    mocks.auth.loading = false;
    mocks.desktopRuntime.isDesktop = true;
    mocks.desktopRuntime.loading = false;
    mocks.desktopRuntime.desktopRuntimeMode = "local-only";
    mocks.desktopRuntime.localProfile = {
      localProfileId: "local-profile-1",
      displayName: "Local Profile",
    };
    mocks.desktopRuntime.settings = {};
  });

  it("renders the unified nav route for a valid Local-Only profile", () => {
    render(
      <MemoryRouter initialEntries={["/nav"]}>
        <ProtectedRoute>
          <main>Unified Dashboard</main>
        </ProtectedRoute>
      </MemoryRouter>,
    );

    expect(screen.getByText("Unified Dashboard")).toBeInTheDocument();
    expect(screen.queryByText("Local workspace")).not.toBeInTheDocument();
  });

  it("does not expose local content when central runtime binding failed or was signed out", () => {
    mocks.auth.isAuthenticated = false;
    render(
      <MemoryRouter initialEntries={["/nav"]}>
        <ProtectedRoute>
          <main>Private local content</main>
        </ProtectedRoute>
      </MemoryRouter>,
    );
    expect(screen.queryByText("Private local content")).not.toBeInTheDocument();
    expect(screen.getByRole("heading")).toBeInTheDocument();
  });

  it("renders the Stats route for a valid Local-Only profile", () => {
    render(
      <MemoryRouter initialEntries={["/performance"]}>
        <ProtectedRoute>
          <main>Performance Dashboard</main>
        </ProtectedRoute>
      </MemoryRouter>,
    );

    expect(screen.getByText("Performance Dashboard")).toBeInTheDocument();
  });

  it("renders network-backed podcast discovery for a valid Local-Only profile", () => {
    render(
      <MemoryRouter initialEntries={["/podcast/search"]}>
        <ProtectedRoute>
          <main>Podcast Search</main>
        </ProtectedRoute>
      </MemoryRouter>,
    );

    expect(screen.getByText("Podcast Search")).toBeInTheDocument();
  });

  it("renders a capability state instead of cloud login for unsupported local routes", () => {
    render(
      <MemoryRouter initialEntries={["/debug/analytics-tracker"]}>
        <ProtectedRoute>
          <main>Analytics Debug</main>
        </ProtectedRoute>
      </MemoryRouter>,
    );

    expect(screen.queryByText("Analytics Debug")).not.toBeInTheDocument();
    expect(
      screen.getByRole("heading", {
        name: "Connect to a server to use this feature",
      }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute(
      "href",
      "/nav",
    );
  });
});
