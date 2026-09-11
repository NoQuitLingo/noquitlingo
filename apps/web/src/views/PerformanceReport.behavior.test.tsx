import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Suspense } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { expect, it, vi } from "vitest";

import AppTopNav from "../components/layout/AppTopNav";
import PerformanceReportView from "./PerformanceReport";

const chartModule = vi.hoisted(() => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { pending, release: () => release() };
});

vi.mock("../components/performance", async () => {
  await chartModule.pending;
  return { default: () => <div>Loaded statistics</div> };
});
vi.mock("../context/AuthContext", () => ({
  useAuth: () => ({ user: { username: "Ada" } }),
}));
vi.mock("../components/layout/AccountMenu", () => ({
  AccountMenu: () => null,
}));

it("keeps navigation and a Stats skeleton usable while cold chart modules are pending", async () => {
  const user = userEvent.setup();
  const { container } = render(
    <MemoryRouter initialEntries={["/nav"]}>
      <Suspense fallback={<div>Whole app loading</div>}>
        <Routes>
          <Route
            path="/nav"
            element={
              <>
                <AppTopNav activeTab="home" />
                <h1>Home content</h1>
              </>
            }
          />
          <Route path="/performance" element={<PerformanceReportView />} />
        </Routes>
      </Suspense>
    </MemoryRouter>,
  );
  const tabs = () =>
    within(
      container.querySelector("[data-lumoralingo-top-nav-tabs]") as HTMLElement,
    );
  await user.click(tabs().getByRole("button", { name: "Stats" }));
  expect(await screen.findAllByTestId("stats-kpi-skeleton")).toHaveLength(4);
  expect(tabs().getByRole("button", { name: "Stats" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  expect(tabs().getAllByRole("button")).toHaveLength(5);
  expect(screen.queryByText("Whole app loading")).not.toBeInTheDocument();

  // A pending chunk must not trap the user on an empty/unresponsive route.
  await user.click(tabs().getByRole("button", { name: "Home" }));
  expect(
    await screen.findByRole("heading", { name: "Home content" }),
  ).toBeVisible();
  await user.click(tabs().getByRole("button", { name: "Stats" }));
  expect(await screen.findAllByTestId("stats-kpi-skeleton")).toHaveLength(4);
  await act(async () => chartModule.release());
  expect(await screen.findByText("Loaded statistics")).toBeVisible();
  expect(screen.queryByText("Whole app loading")).not.toBeInTheDocument();
  expect(screen.queryAllByTestId("stats-kpi-skeleton")).toHaveLength(0);
});
