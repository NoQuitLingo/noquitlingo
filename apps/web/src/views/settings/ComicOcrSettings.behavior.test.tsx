import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { authService } from "@noquitlingo/api";
import { ToastProvider } from "../../components/ui/Toast";
import {
  comicOcrProvider,
  comicResumeKey,
  rememberDeviceComicPage,
  type DeviceComicOcr,
} from "../../utils/deviceComicOcr";
import { ComicOcrOptions } from "./ComicOcrSettings";

const scope = "comic-owner";
const initial = {
  bytes: 2_066_168_056,
  installed: false,
  installing: false,
  received: 0,
  hasResults: false,
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

function setup() {
  const api = {
    setOwner: vi.fn(),
    read: vi.fn(),
    scan: vi.fn(),
    cancel: vi.fn(),
    clearResults: vi.fn(),
    status: vi.fn().mockResolvedValue(initial),
    subscribe: vi.fn<DeviceComicOcr["subscribe"]>().mockReturnValue(vi.fn()),
    install: vi.fn(),
    cancelInstall: vi.fn(),
    removeModel: vi.fn(),
  };
  vi.stubGlobal("noQuitLingoDesktop", { comicOcr: api });
  const mount = () =>
    render(
      <ToastProvider>
        <ComicOcrOptions scope={scope} api={api} />
      </ToastProvider>,
    );
  const user = userEvent.setup();
  return { user, api, mount, view: mount() };
}

it("opts in per account without starting downloads or issuing OCR jobs", async () => {
  const { user, api, mount, view } = setup();
  expect(comicOcrProvider(scope)).toBe("server");
  expect(api.status).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "On this device" }));
  expect(await screen.findByText("2.07 GB")).toBeVisible();
  expect(screen.queryByText("Clear saved scans")).toBeNull();
  expect(comicOcrProvider(scope)).toBe("device");
  expect(comicOcrProvider("another-account")).toBe("server");
  view.unmount();
  mount();
  expect(await screen.findByText("PaddleOCR-VL 1.8")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Server" }));
  expect(screen.queryByText("PaddleOCR-VL 1.8")).toBeNull();
  expect(api.install).not.toHaveBeenCalled();
  expect(api.scan).not.toHaveBeenCalled();
  expect(api.read).not.toHaveBeenCalled();
});

it("cancels a download silently, retries a failure and refreshes the installed model", async () => {
  const { user, api } = setup();
  const flight = Promise.withResolvers<void>();
  api.install
    .mockReturnValueOnce(flight.promise)
    .mockRejectedValueOnce(new Error("/private/path"));
  api.cancelInstall.mockImplementation(async () =>
    flight.reject(new Error("cancelled")),
  );
  await user.click(screen.getByRole("button", { name: "On this device" }));
  await user.click(await screen.findByRole("button", { name: "Download" }));
  const update = api.subscribe.mock.calls[0][0];
  act(() =>
    update({ ...initial, installing: true, received: initial.bytes / 4 }),
  );
  expect(screen.getByRole("progressbar")).toHaveAttribute(
    "aria-valuenow",
    "25",
  );
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(await screen.findByRole("button", { name: "Download" })).toBeEnabled();
  expect(screen.queryByRole("alert")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Download" }));
  expect(await screen.findByRole("alert")).not.toHaveTextContent(
    "/private/path",
  );
  api.status.mockResolvedValue({ ...initial, installed: true });
  await user.click(screen.getByRole("button", { name: /Retry|Try again/ }));
  expect(await screen.findByText("Installed")).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("keeps saved scans when removing the model and clears only the current owner's results after confirmation", async () => {
  const { user, api } = setup();
  vi.spyOn(authService, "getVerifiedLocalSubject").mockResolvedValue("owner");
  rememberDeviceComicPage(scope, { sourceId: "comic:book:0", pageIndex: 2 });
  api.status.mockResolvedValue({
    ...initial,
    installed: true,
    hasResults: true,
  });
  await user.click(screen.getByRole("button", { name: "On this device" }));
  await user.click(await screen.findByRole("button", { name: "Remove" }));
  expect(api.removeModel).not.toHaveBeenCalled();
  api.status.mockResolvedValue({ ...initial, hasResults: true });
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Remove" }),
  );
  expect(api.removeModel).toHaveBeenCalledOnce();
  expect(localStorage.getItem(comicResumeKey(scope))).not.toBeNull();
  expect(api.clearResults).not.toHaveBeenCalled();
  await user.click(
    await screen.findByRole("button", { name: "Clear saved scans" }),
  );
  expect(api.clearResults).not.toHaveBeenCalled();
  api.status.mockResolvedValue(initial);
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Clear" }),
  );
  await waitFor(() =>
    expect(api.clearResults).toHaveBeenCalledExactlyOnceWith(scope),
  );
  await waitFor(() =>
    expect(screen.queryByText("Clear saved scans")).toBeNull(),
  );
  expect(localStorage.getItem(comicResumeKey(scope))).toBeNull();
  expect(comicOcrProvider(scope)).toBe("device");
});
