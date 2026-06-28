/** @vitest-environment jsdom */

import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

import AppTopNav from "./AppTopNav";

vi.mock("../../context/AuthContext", () => ({
  useAuth: () => ({
    user: { username: "Ada", email: "ada@example.com" },
  }),
}));

vi.mock("./AccountMenu", () => ({
  AccountMenu: () => <div>Account menu</div>,
}));

describe("AppTopNav brand", () => {
  it("uses the product icon as the desktop-only home brand mark", () => {
    render(
      <MemoryRouter>
        <AppTopNav activeTab="home" />
      </MemoryRouter>,
    );

    const homeButton = screen.getByRole("button", { name: "Go home" });
    const brandIcon = homeButton.querySelector("img");

    expect(homeButton.textContent).toBe("");
    expect(brandIcon?.getAttribute("src")).toBe(
      "/lumoralingo-icon-bubble.svg",
    );
    expect(homeButton.querySelector("svg")).toBeNull();
    expect(homeButton.closest("nav")?.className).toContain("hidden");
    expect(homeButton.closest("nav")?.className).toContain("lg:block");
  });

});
