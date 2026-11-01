import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import ProtectedRoute from "./ProtectedRoute";
import { authService } from "@lumoralingo/api";

const mocks = vi.hoisted(() => ({
  auth: {
    isAuthenticated: false,
    loading: false,
    user: null as {
      email: string;
      is_verified: boolean;
      email_verification_required: boolean;
    } | null,
    revalidateUserProfile: vi.fn().mockResolvedValue(undefined),
    logout: vi.fn().mockResolvedValue(undefined),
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
    mocks.auth.user = null;
    mocks.desktopRuntime.isDesktop = true;
    mocks.desktopRuntime.loading = false;
    mocks.desktopRuntime.desktopRuntimeMode = "local-only";
    mocks.desktopRuntime.localProfile = {
      localProfileId: "local-profile-1",
      displayName: "Local Profile",
    };
    mocks.desktopRuntime.settings = {};
  });

  it("does not mount learning until the remote account is email-verified", async () => {
    mocks.desktopRuntime.isDesktop = false;
    mocks.auth.user = {
      email: "pending@example.com",
      is_verified: false,
      email_verification_required: true,
    };
    authService.setSessionScope("pending-account");
    const status = vi
      .spyOn(authService, "getEmailVerificationStatus")
      .mockResolvedValue({
        available: true,
        is_verified: false,
        retry_after_seconds: 60,
        verification_retry_after_seconds: 0,
        code_active: true,
        attempts_remaining: 3,
        turnstile_required: false,
      });
    const view = render(
      <MemoryRouter initialEntries={["/nav"]}>
        <ProtectedRoute>
          <main>Learning content</main>
        </ProtectedRoute>
      </MemoryRouter>,
    );
    expect(screen.queryByText("Learning content")).not.toBeInTheDocument();
    expect(await screen.findByText("Verify your email")).toBeInTheDocument();
    mocks.auth.user.is_verified = true;
    view.rerender(
      <MemoryRouter initialEntries={["/nav"]}>
        <ProtectedRoute>
          <main>Learning content</main>
        </ProtectedRoute>
      </MemoryRouter>,
    );
    expect(screen.getByText("Learning content")).toBeInTheDocument();
    status.mockRestore();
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
