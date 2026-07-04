// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider, useAuth } from "./AuthContext";

const mocks = vi.hoisted(() => {
  const runtimeState = {
    isDesktop: true,
    loading: false,
    desktopRuntimeMode: "unset",
    localProfile: null as null | {
      localProfileId: string;
      displayName: string;
    },
  };

  return {
    runtimeState,
    getCurrentUser: vi.fn(),
    login: vi.fn(),
    logout: vi.fn(),
  };
});

vi.mock("../api/auth", () => ({
  getCurrentUser: mocks.getCurrentUser,
  login: mocks.login,
  logout: mocks.logout,
}));

vi.mock("./DesktopRuntimeContext", () => ({
  useDesktopRuntime: () => mocks.runtimeState,
}));

function Probe() {
  const { loading, isAuthenticated, user } = useAuth();
  return (
    <div>
      <div data-testid="loading">{String(loading)}</div>
      <div data-testid="authenticated">{String(isAuthenticated)}</div>
      <div data-testid="user-id">{String(user?.id || "")}</div>
    </div>
  );
}

function renderAuthProvider() {
  return render(
    <AuthProvider>
      <Probe />
    </AuthProvider>,
  );
}

describe("AuthProvider desktop runtime gate", () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    mocks.getCurrentUser.mockReset();
    mocks.login.mockReset();
    mocks.logout.mockReset();
    mocks.runtimeState.isDesktop = true;
    mocks.runtimeState.loading = false;
    mocks.runtimeState.desktopRuntimeMode = "unset";
    mocks.runtimeState.localProfile = null;
  });

  it("does not call cloud auth before desktop runtime mode is selected", async () => {
    renderAuthProvider();

    await waitFor(() =>
      expect(screen.getByTestId("loading")).toHaveTextContent("false"),
    );
    expect(screen.getByTestId("authenticated")).toHaveTextContent("false");
    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
  });

  it("uses the local profile as a local-only session without cloud auth", async () => {
    mocks.runtimeState.desktopRuntimeMode = "local-only";
    mocks.runtimeState.localProfile = {
      localProfileId: "local-profile-1",
      displayName: "Local Profile",
    };

    renderAuthProvider();

    await waitFor(() =>
      expect(screen.getByTestId("loading")).toHaveTextContent("false"),
    );
    expect(screen.getByTestId("authenticated")).toHaveTextContent("true");
    expect(screen.getByTestId("user-id")).toHaveTextContent(
      "local:local-profile-1",
    );
    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
  });

  it("calls cloud auth in cloud mode", async () => {
    mocks.runtimeState.desktopRuntimeMode = "cloud";
    mocks.getCurrentUser.mockResolvedValue({
      id: 7,
      email: "ada@example.com",
    });

    renderAuthProvider();

    await waitFor(() =>
      expect(screen.getByTestId("authenticated")).toHaveTextContent("true"),
    );
    expect(screen.getByTestId("user-id")).toHaveTextContent("7");
    expect(mocks.getCurrentUser).toHaveBeenCalledTimes(1);
  });
});
