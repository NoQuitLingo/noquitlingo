import React from "react";
import { FlatList } from "react-native";
import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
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
jest.mock("@lumoralingo/api", () => ({
  apiGet: jest.fn(),
  authService: { captureRuntimeGuard: () => () => true },
}));
const mockShowRefreshNotice = jest.fn();
jest.mock("../../components/ui/nativeNotice", () => ({
  showRefreshNotice: (...args: unknown[]) => mockShowRefreshNotice(...args),
}));
jest.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => ({ getScope: () => "weak-points-account" }),
}));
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

const retainedItem = {
  text: "fixture-word",
  item_type: "word",
  encounter_count: 2,
  in_review_queue: false,
  source_types: [],
  review_count: 0,
  sample_contexts: [],
};
const page = { items: [retainedItem], total: 2, limit: 20, offset: 0 };
function mount() {
  return render(
    <QueryClientProvider client={client}>
      <WeakPointsRoute />
    </QueryClientProvider>,
  );
}

it("does not animate pull refresh during a background revalidation or pagination", async () => {
  jest.mocked(apiGet).mockResolvedValue(page);
  const view = mount();
  await screen.findByText("fixture-word");
  let release!: (value: unknown) => void;
  jest.mocked(apiGet).mockImplementation(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  let refresh!: Promise<void>;
  act(() => {
    refresh = client.refetchQueries({ queryKey: ["weak-points"] });
  });
  await waitFor(() => expect(client.isFetching()).toBe(1));
  expect(view.UNSAFE_getByType(FlatList).props.refreshing).toBe(false);
  expect(screen.getByText("fixture-word")).toBeTruthy();
  await act(async () => {
    release(page);
    await refresh;
  });
  fireEvent.press(screen.getByText("Load More (1 / 2)"));
  await waitFor(() => expect(client.isFetching()).toBe(1));
  expect(view.UNSAFE_getByType(FlatList).props.refreshing).toBe(false);
  await act(async () =>
    release({
      items: [{ ...retainedItem, text: "next-word" }],
      total: 2,
      limit: 20,
      offset: 1,
    }),
  );
  await screen.findByText("next-word");
  expect(mockShowRefreshNotice).not.toHaveBeenCalled();
});

it("keeps retained rows through automatic and explicit failures, notifying only for the gesture", async () => {
  jest.mocked(apiGet).mockResolvedValue(page);
  const view = mount();
  await screen.findByText("fixture-word");
  jest.mocked(apiGet).mockRejectedValue(new Error("private backend failure"));
  await act(async () => {
    await client.refetchQueries({ queryKey: ["weak-points"] });
  });
  expect(screen.getByText("fixture-word")).toBeTruthy();
  expect(screen.queryByText("Failed to load weak points.")).toBeNull();
  expect(mockShowRefreshNotice).not.toHaveBeenCalled();
  fireEvent(view.UNSAFE_getByType(FlatList), "refresh");
  await waitFor(() => expect(mockShowRefreshNotice).toHaveBeenCalledTimes(1));
  expect(mockShowRefreshNotice).toHaveBeenCalledWith(
    expect.objectContaining({ id: "learning:weakPoints.errors.refreshNotice" }),
  );
  expect(screen.getByText("fixture-word")).toBeTruthy();
  expect(view.UNSAFE_getByType(FlatList).props.refreshing).toBe(false);
  expect(screen.queryByText("private backend failure")).toBeNull();
});

it("settles an offline manual refresh rather than leaving the retained list spinning", async () => {
  jest.mocked(apiGet).mockResolvedValue(page);
  const view = mount();
  await screen.findByText("fixture-word");
  const requests = jest.mocked(apiGet).mock.calls.length;
  onlineManager.setOnline(false);
  fireEvent(view.UNSAFE_getByType(FlatList), "refresh");
  await waitFor(() => expect(mockShowRefreshNotice).toHaveBeenCalledTimes(1));
  expect(view.UNSAFE_getByType(FlatList).props.refreshing).toBe(false);
  expect(apiGet).toHaveBeenCalledTimes(requests);
  expect(screen.getByText("fixture-word")).toBeTruthy();
});

it("retains the first page and offers the same load-more action after a failed next page", async () => {
  jest.mocked(apiGet).mockResolvedValue(page);
  mount();
  await screen.findByText("fixture-word");
  jest.mocked(apiGet).mockRejectedValue(new Error("private pagination error"));
  fireEvent.press(screen.getByText("Load More (1 / 2)"));
  await waitFor(() =>
    expect(mockShowRefreshNotice).toHaveBeenCalledWith(
      expect.objectContaining({ id: "learning:weakPoints.errors.moreNotice" }),
    ),
  );
  expect(screen.getByText("fixture-word")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  jest.mocked(apiGet).mockResolvedValue({
    items: [{ ...retainedItem, text: "next-word" }],
    total: 2,
    limit: 20,
    offset: 1,
  });
  fireEvent.press(screen.getByText("Load More (1 / 2)"));
  await screen.findByText("next-word");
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

  const retry = screen.getByRole("button", { name: "Retry" });
  await act(async () => fireEvent.press(retry));
  expect(screen.getByText("Failed to load weak points.")).toBeTruthy();
  expect(mockShowRefreshNotice).not.toHaveBeenCalled();

  jest
    .mocked(refreshMobileQueryConnectivity)
    .mockImplementation(() => onlineManager.setOnline(true));
  fireEvent.press(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("No weak points found")).toBeTruthy();
  expect(refreshMobileQueryConnectivity).toHaveBeenCalledTimes(2);
});
