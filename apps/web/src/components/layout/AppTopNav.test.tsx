/** @vitest-environment jsdom */

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { createI18nRuntime } from "@lumoralingo/i18n";
import { I18nProvider } from "@lumoralingo/i18n/react";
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
  delete (window as { lumoraDesktop?: unknown }).lumoraDesktop;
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
    expect(screen.getAllByText("资料库")).toHaveLength(2);
    expect(screen.getAllByText("播客")).toHaveLength(2);
    expect(screen.getAllByText("复习")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "返回首页" })).not.toBeNull();
  });
});

describe("AppTopNav desktop contrast styling", () => {
  it("shows a thin avatar ring without the full account capsule by default", () => {
    renderNav();

    const accountButton = screen.getByRole("button", { name: /ada/i });
    const accountAvatar = accountButton.querySelector(
      '[data-lumoralingo-account-avatar="true"]',
    );
    const classArray = accountButton.className.split(" ");

    expect(classArray).toContain("bg-transparent");
    expect(classArray).toContain("border-transparent");
    expect(classArray).not.toContain("bg-surface-card");
    expect(classArray).not.toContain("border-border-default");
    expect(accountAvatar?.className.split(" ")).toContain("ring-1");
    expect(accountAvatar?.className.split(" ")).toContain(
      "ring-border-default",
    );
  });

  it("restores the raised capsule chrome on hover and keyboard focus", () => {
    renderNav();

    const accountButton = screen.getByRole("button", { name: /ada/i });
    expect(accountButton.className).toContain(
      "group-hover/account-control:bg-surface-raised",
    );
    expect(accountButton.className).toContain(
      "group-hover/account-control:border-border-default",
    );
    expect(accountButton.className).toContain(
      "group-focus-within/account-control:bg-surface-raised",
    );
    expect(accountButton.className).toContain(
      "group-focus-within/account-control:border-border-default",
    );
  });

  it("shows only the avatar with compact padding until hovered or focused", () => {
    renderNav();

    const accountButton = screen.getByRole("button", { name: /ada/i });
    const accountDetails = accountButton.querySelector(
      '[data-lumoralingo-account-details="true"]',
    );

    expect(accountButton.className).toContain("overflow-hidden");
    expect(accountButton.className.split(" ")).toContain("p-1.5");
    expect(accountButton.className).toContain(
      "group-hover/account-control:px-3",
    );
    expect(accountButton.className).toContain(
      "group-focus-within/account-control:px-3",
    );
    expect(accountDetails?.className).toContain("max-w-0");
    expect(accountDetails?.className).toContain("opacity-0");
    expect(accountDetails?.className).toContain(
      "group-hover/account-control:max-w-[9.5rem]",
    );
    expect(accountDetails?.className).toContain(
      "group-hover/account-control:opacity-100",
    );
    expect(accountDetails?.className).toContain(
      "group-focus-within/account-control:max-w-[9.5rem]",
    );
    expect(accountDetails?.className).toContain(
      "group-focus-within/account-control:opacity-100",
    );
  });

  it("renders the six desktop tabs without group container chrome", () => {
    renderNav();

    const tabRegion = document.querySelector("[data-lumoralingo-top-nav-tabs]");
    const navButtons = Array.from(tabRegion?.querySelectorAll("button") ?? []);
    const tabList = navButtons[0]?.parentElement;
    const tabListClasses = tabList?.className.split(" ") ?? [];

    expect(navButtons).toHaveLength(6);
    expect(tabListClasses).not.toContain("rounded-full");
    expect(tabListClasses).not.toContain("border");
    expect(tabListClasses).not.toContain("bg-surface-card");
    expect(tabListClasses).not.toContain("p-1");

    navButtons.forEach((button) => {
      const backgroundClasses = button.className
        .split(" ")
        .filter((className) => /^(?:hover:)?bg-/.test(className));
      // Keep the resting tabs container-free, with feedback only on interaction.
      expect(backgroundClasses).toEqual(["hover:bg-action-ghost-bgHover"]);
      // Remounting the destination header must not fade its hovered tab from transparent.
      expect(button.className.split(" ")).toContain("transition-[color]");
      expect(button.className.split(" ")).not.toContain("transition-colors");
      expect(button.className.split(" ")).toContain(
        "active:bg-action-ghost-bgHover",
      );
    });
  });

  it("uses the same opaque canvas background as desktop page content", () => {
    renderNav();

    const desktopNav = screen
      .getByRole("button", { name: "Go home" })
      .closest("nav");
    const navClasses = desktopNav?.className.split(" ") ?? [];

    expect(navClasses).toContain("bg-surface-desktopCanvas");
    expect(navClasses).not.toContain("bg-surface-canvas/90");
    expect(navClasses).not.toContain("backdrop-blur-md");
  });

  it("preserves mobile nav button styling independently", () => {
    render(
      <MemoryRouter>
        <AppTopNav activeTab="home" />
      </MemoryRouter>,
    );

    const mobileNav = screen.getAllByRole("navigation")[1];
    const mobileButtons = mobileNav.querySelectorAll("button");

    // Mobile buttons should have their own independent styling
    expect(mobileButtons.length).toBeGreaterThan(0);
    mobileButtons.forEach((button) => {
      // Mobile inactive buttons should show secondary text color with hover changes
      const className = button.className;
      const isActive = className.includes("bg-action-primary-bg");
      if (!isActive) {
        expect(
          className.includes("text-text-muted") ||
            className.includes("text-text-secondary"),
        ).toBe(true);
      }
    });
  });
});

describe("AppTopNav brand", () => {
  it("uses the product icon as the desktop-only home brand mark", () => {
    renderNav();

    const homeButton = screen.getByRole("button", { name: "Go home" });
    const brandIcon = homeButton.querySelector("img");

    expect(homeButton.textContent).toBe("");
    expect(brandIcon?.getAttribute("src")).toBe("/lumoralingo-icon-bubble.svg");
    expect(homeButton.querySelector("svg")).toBeNull();
    expect(homeButton.closest("nav")?.className).toContain("hidden");
    expect(homeButton.closest("nav")?.className).toContain("lg:block");
    expect(homeButton.closest("nav")?.className).toContain("py-2.5");
  });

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
    window.lumoraDesktop = {
      minimizeWindow,
      toggleMaximizeWindow,
      closeWindow,
    } as typeof window.lumoraDesktop;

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
        ?.getAttribute("data-lumoralingo-app-top-nav"),
    ).toBe("true");
  });

  it("uses native macOS controls and keeps the brand clear of traffic lights", () => {
    window.lumoraDesktop = {
      platform: "darwin",
      minimizeWindow: vi.fn().mockResolvedValue(true),
      toggleMaximizeWindow: vi.fn().mockResolvedValue(true),
      closeWindow: vi.fn().mockResolvedValue(true),
    } as typeof window.lumoraDesktop;

    renderNav();

    expect(
      screen.queryByRole("button", { name: "Minimize window" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Maximize window" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Close window" })).toBeNull();

    const desktopNav = screen
      .getByRole("button", { name: "Go home" })
      .closest("nav");
    const brandRail = desktopNav?.querySelector(
      "[data-lumoralingo-top-nav-brand]",
    );
    const accountRail = desktopNav?.querySelector(
      "[data-lumoralingo-top-nav-account]",
    );
    expect(brandRail?.className ?? "").toContain("right-3");
    expect(brandRail?.className ?? "").not.toContain("left-3");
    expect(accountRail?.className ?? "").toContain("right-16");
  });

  it("pins the desktop brand and account rail while centering the tabs", () => {
    renderNav();

    const homeButton = screen.getByRole("button", { name: "Go home" });
    const desktopNav = homeButton.closest("nav");
    const brandRail = desktopNav?.querySelector(
      "[data-lumoralingo-top-nav-brand]",
    );
    const tabRail = desktopNav?.querySelector(
      "[data-lumoralingo-top-nav-tabs]",
    );
    const accountRail = desktopNav?.querySelector(
      "[data-lumoralingo-top-nav-account]",
    );

    expect(brandRail).not.toBeNull();
    expect(tabRail).not.toBeNull();
    expect(accountRail).not.toBeNull();
    expect(brandRail?.className ?? "").toContain("absolute");
    expect(brandRail?.className ?? "").toContain("left-3");
    expect(tabRail?.className ?? "").toContain("justify-center");
    expect(accountRail?.className ?? "").toContain("absolute");
    expect(accountRail?.className ?? "").toContain("right-3");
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
