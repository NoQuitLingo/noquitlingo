import React, { useLayoutEffect } from "react";
import { Pressable, Text } from "react-native";
import {
  act,
  fireEvent,
  render,
  screen,
  userEvent,
  waitFor,
} from "@testing-library/react-native";
import { useLibraryEntryRemoval } from "@noquitlingo/shared";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@noquitlingo/shared/client-cache";
import { LibraryEntryRemovalSheet } from "./LibraryEntryRemovalSheet";

// Exercise the owner through the RN presenter; Expo's Jest views omit native text and actions.
jest.mock("../ui/ConfirmationSheet", () =>
  jest.requireActual("../ui/ConfirmationSheet.tsx"),
);

const mockRemove = jest.fn();
let mockRuntime = 0;
jest.mock("@noquitlingo/api", () => ({
  ...jest.requireActual("@noquitlingo/api"),
  authService: {
    captureRuntimeGuard: () => {
      const epoch = mockRuntime;
      return () => epoch === mockRuntime;
    },
  },
  libraryEntriesApi: { remove: (...args: unknown[]) => mockRemove(...args) },
}));
jest.mock(
  "react-native-safe-area-context",
  () => require("react-native-safe-area-context/jest/mock").default,
);

let cache: ClientReadCache;
const onRemoved = jest.fn();
const onFailure = jest.fn();
let confirmSelected: () => Promise<void>;
function Harness() {
  const removal = useLibraryEntryRemoval({ cache, onRemoved, onFailure });
  useLayoutEffect(() => {
    const selection = removal.data.selection;
    if (selection) confirmSelected = () => removal.actions.confirm(selection);
  }, [removal.data.selection, removal.actions]);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        onPress={() =>
          removal.actions.request({
            kind: "reading",
            itemId: " exact/book:id ",
            title: "Book One",
          })
        }
      >
        <Text>Select book</Text>
      </Pressable>
      <LibraryEntryRemovalSheet {...removal} />
    </>
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRemove.mockReset();
  mockRuntime = 0;
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope("account-a");
});
afterEach(() => cache.dispose());

it.each(["Cancel", "backdrop", "Android back"])(
  "cancels via %s without a mutation",
  async (method) => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.press(screen.getByRole("button", { name: "Select book" }));
    expect(screen.getByText(/Book One.*notes.*progress.*review/i)).toBeTruthy();
    expect(screen.getByText(/other accounts.*downloads/i)).toBeTruthy();
    if (method === "Cancel")
      await user.press(screen.getByRole("button", { name: "Cancel" }));
    else if (method === "backdrop")
      fireEvent.press(
        screen.getByTestId("library-entry-removal-backdrop", {
          includeHiddenElements: true,
        }),
      );
    else
      fireEvent(
        screen.getByTestId("library-entry-removal-modal"),
        "requestClose",
      );
    expect(screen.queryByTestId("library-entry-removal-modal")).toBeNull();
    expect(mockRemove).not.toHaveBeenCalled();
  },
);

it("keeps pending work non-dismissible, maps an unknown failure safely, and retries the same target", async () => {
  let reject!: (error: Error) => void;
  mockRemove.mockImplementationOnce(
    () =>
      new Promise((_resolve, rejectPromise) => {
        reject = rejectPromise;
      }),
  );
  mockRemove.mockResolvedValueOnce({});
  const user = userEvent.setup();
  render(<Harness />);
  await user.press(screen.getByRole("button", { name: "Select book" }));
  const lateConfirm = confirmSelected;
  await user.press(screen.getByRole("button", { name: "Remove" }));
  expect(mockRemove).toHaveBeenCalledWith("reading", " exact/book:id ", {
    signal: expect.any(AbortSignal),
  });
  const signal = mockRemove.mock.calls[0]![2].signal;
  expect(screen.getByRole("button", { name: /^Removing/ })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  act(() => {
    lateConfirm();
  });
  fireEvent(screen.getByTestId("library-entry-removal-modal"), "requestClose");
  fireEvent.press(
    screen.getByTestId("library-entry-removal-backdrop", {
      includeHiddenElements: true,
    }),
  );
  expect(screen.getByTestId("library-entry-removal-modal")).toBeTruthy();
  expect(mockRemove).toHaveBeenCalledTimes(1);
  await act(async () =>
    reject(
      new Error("private /storage/book https://secret.invalid?token=secret"),
    ),
  );
  expect(screen.getByRole("alert")).toHaveTextContent(
    /couldn.t confirm removal/i,
  );
  expect(screen.queryByText(/secret|storage/)).toBeNull();
  expect(onFailure).toHaveBeenCalledTimes(1);
  await user.press(screen.getByRole("button", { name: "Remove" }));
  await waitFor(() =>
    expect(screen.queryByTestId("library-entry-removal-modal")).toBeNull(),
  );
  expect(mockRemove).toHaveBeenNthCalledWith(2, "reading", " exact/book:id ", {
    signal,
  });
  expect(onRemoved).toHaveBeenCalledTimes(1);
});

it("retires A→B→A confirmation and ignores an already-queued old confirm event", async () => {
  const user = userEvent.setup();
  render(<Harness />);
  await user.press(screen.getByRole("button", { name: "Select book" }));
  const oldConfirm = confirmSelected;
  act(() => {
    mockRuntime += 1;
    cache.setScope("account-b");
    mockRuntime += 1;
    cache.setScope("account-a");
  });
  expect(screen.queryByTestId("library-entry-removal-modal")).toBeNull();
  await user.press(screen.getByRole("button", { name: "Select book" }));
  await act(async () => oldConfirm());
  expect(mockRemove).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Remove" })).toBeEnabled();
  expect(onRemoved).not.toHaveBeenCalled();
});

it("aborts pending work on scope retirement and unmount, without letting late completion dismiss a new selection", async () => {
  let resolve!: (value: object) => void;
  mockRemove.mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const user = userEvent.setup();
  const view = render(<Harness />);
  await user.press(screen.getByRole("button", { name: "Select book" }));
  await user.press(screen.getByRole("button", { name: "Remove" }));
  const retiredSignal = mockRemove.mock.calls[0]![2].signal;
  act(() => {
    cache.setScope("account-b");
    cache.setScope("account-a");
  });
  expect(retiredSignal.aborted).toBe(true);
  await user.press(screen.getByRole("button", { name: "Select book" }));
  await act(async () => resolve({}));
  expect(screen.getByRole("button", { name: "Remove" })).toBeEnabled();
  expect(onRemoved).not.toHaveBeenCalled();
  await user.press(screen.getByRole("button", { name: "Remove" }));
  const unmountedSignal = mockRemove.mock.calls[1]![2].signal;
  view.unmount();
  expect(unmountedSignal.aborted).toBe(true);
  await act(async () => resolve({}));
  expect(onRemoved).not.toHaveBeenCalled();
});
