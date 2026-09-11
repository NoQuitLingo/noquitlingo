import React from "react";
import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
} from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react-native";
import { apiGet } from "@lumoralingo/api";
import WeakPointsRoute from "../../../app/weak-points";
import { refreshMobileQueryConnectivity } from "../../lib/queryLifecycle";

jest.mock("lucide-react-native", () => ({
  Search: () => null,
  ChevronLeft: () => null,
  BookOpen: () => null,
  Brain: () => null,
  ChevronDown: () => null,
  Clock3: () => null,
  Link2: () => null,
}));
jest.mock("@lumoralingo/api", () => ({ apiGet: jest.fn() }));
jest.mock("expo-router", () => ({ useRouter: () => ({ back: jest.fn() }) }));
jest.mock("../../lib/queryLifecycle", () => ({
  refreshMobileQueryConnectivity: jest.fn(),
}));

let client: QueryClient;
beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(refreshMobileQueryConnectivity).mockReset();
  onlineManager.setOnline(true);
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  jest
    .mocked(apiGet)
    .mockResolvedValue({ items: [], total: 0, limit: 20, offset: 0 });
});
afterEach(() => {
  cleanup();
  client.clear();
  onlineManager.setOnline(true);
});

it("does not report no weak points when the query is paused, and Retry rechecks connectivity", async () => {
  onlineManager.setOnline(false);
  render(
    <QueryClientProvider client={client}>
      <WeakPointsRoute />
    </QueryClientProvider>,
  );
  expect(await screen.findByText("Failed to load weak points.")).toBeTruthy();
  expect(screen.queryByText("No weak points found")).toBeNull();
  expect(apiGet).not.toHaveBeenCalled();
  jest
    .mocked(refreshMobileQueryConnectivity)
    .mockImplementation(() => onlineManager.setOnline(true));
  fireEvent.press(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("No weak points found")).toBeTruthy();
  expect(refreshMobileQueryConnectivity).toHaveBeenCalledTimes(1);
});
