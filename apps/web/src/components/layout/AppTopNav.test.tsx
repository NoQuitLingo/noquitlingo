/** @vitest-environment jsdom */

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { createI18nRuntime } from "@noquitlingo/i18n";
import { I18nProvider } from "@noquitlingo/i18n/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import AppTopNav from "./AppTopNav";

const { mockConfirmAccountRemoval } = vi.hoisted(() => ({
  mockConfirmAccountRemoval: vi.fn(),
}));

const renderNav = () =>
  render(
    <MemoryRouter>
      <AppTopNav activeTab="home" />
    </MemoryRouter>,
  );

vi.mock("../../context/AuthContext", () => ({
  useAuth: () => ({
    user: { username: "Ada", email: "ada@example.com" },
  }),
}));

vi.mock("./AccountMenu", async () => {
  const React = await import("react");
  const { ConfirmDialog } = await import("../ui/Dialog");

  return {
    AccountMenu: () => {
      const [confirmOpen, setConfirmOpen] = React.useState(false);
      return (
        <div>
          <span>Account menu</span>
          <button type="button" onClick={() => setConfirmOpen(true)}>
            Remove saved account
          </button>
          <ConfirmDialog
            isOpen={confirmOpen}
            onClose={() => setConfirmOpen(false)}
            onConfirm={mockConfirmAccountRemoval}
            title="Delete saved account?"
            message="This removes the saved session on this device."
            confirmText="Delete"
            confirmVariant="danger"
          />
        </div>
      );
    },
  };
});

afterEach(() => {
  cleanup();
  mockConfirmAccountRemoval.mockReset();
  delete (window as { noQuitLingoDesktop?: unknown }).noQuitLingoDesktop;
});

describe("AppTopNav localization", () => {
  it("renders navigation labels from the active locale", async () => {
    const runtime = await createI18nRuntime({ locale: "zh-CN" });

    render(
      <I18nProvider runtime={runtime}>
        <MemoryRouter>
          <AppTopNav activeTab="home" />
        </MemoryRouter>
      </I18nProvider>,
    );

    expect(screen.getAllByText("首页")).toHaveLength(2);
    expect(screen.getAllByText("书架")).toHaveLength(2);
    expect(screen.getAllByText("播客")).toHaveLength(2);
    expect(screen.getAllByText("复习")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "返回首页" })).not.toBeNull();
  });
});

describe("AppTopNav navigation", () => {
  it("renders the six desktop navigation tabs", () => {
    renderNav();
    const tabRegion = document.querySelector("[data-noquitlingo-top-nav-tabs]");
    expect(tabRegion?.querySelectorAll("button")).toHaveLength(6);
  });
});

describe("AppTopNav brand", () => {
  it("keeps desktop window controls out of the regular web header", () => {
    renderNav();

    expect(
      screen.queryByRole("button", { name: "Minimize window" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Maximize window" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Close window" })).toBeNull();
  });

  it("renders desktop window controls when the preload API is present", async () => {
    const user = userEvent.setup();
    const minimizeWindow = vi.fn().mockResolvedValue(true);
    const toggleMaximizeWindow = vi.fn().mockResolvedValue(true);
    const closeWindow = vi.fn().mockResolvedValue(true);
    window.noQuitLingoDesktop = {
      minimizeWindow,
      toggleMaximizeWindow,
      closeWindow,
    } as typeof window.noQuitLingoDesktop;

    renderNav();

    await user.click(screen.getByRole("button", { name: "Minimize window" }));
    await user.click(screen.getByRole("button", { name: "Maximize window" }));
    const closeButton = screen.getByRole("button", { name: "Close window" });
    await user.click(closeButton);

    expect(minimizeWindow).toHaveBeenCalledTimes(1);
    expect(toggleMaximizeWindow).toHaveBeenCalledTimes(1);
    expect(closeWindow).toHaveBeenCalledTimes(1);
    expect(closeButton.className).toContain("hover:bg-surface-raisedHover");
    expect(closeButton.className).toContain("hover:text-status-error-fg");
    expect(
      screen
        .getByRole("button", { name: "Minimize window" })
        .closest("nav")
        ?.getAttribute("data-noquitlingo-app-top-nav"),
    ).toBe("true");
  });

  it("uses native macOS controls and keeps the brand clear of traffic lights", () => {
    window.noQuitLingoDesktop = {
      platform: "darwin",
      minimizeWindow: vi.fn().mockResolvedValue(true),
      toggleMaximizeWindow: vi.fn().mockResolvedValue(true),
      closeWindow: vi.fn().mockResolvedValue(true),
    } as typeof window.noQuitLingoDesktop;

    renderNav();

    expect(
      screen.queryByRole("button", { name: "Minimize window" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Maximize window" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Close window" })).toBeNull();
  });

  it("keeps a portaled account confirmation mounted through its confirm click", async () => {
    const user = userEvent.setup();
    renderNav();

    await user.click(screen.getByRole("button", { name: /ada/i }));
    await user.click(
      screen.getByRole("button", { name: "Remove saved account" }),
    );
    await user.click(screen.getByRole("button", { name: "Delete" }));

    expect(mockConfirmAccountRemoval).toHaveBeenCalledTimes(1);
  });
});
