import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError, authService } from "@noquitlingo/api";
import {
  bindClientPolicyAdmission,
  ensureClientCapabilities,
  refreshClientCapabilities,
} from "@noquitlingo/shared/client-policy";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@noquitlingo/shared/client-cache";
const state = vi.hoisted(() => ({
  submit: vi.fn(),
  capability: vi.fn(),
  local: false,
}));
vi.mock("@noquitlingo/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@noquitlingo/api")>()),
  readClientCapabilities: state.capability,
  feedbackApi: { submit: state.submit },
}));
vi.mock("../../context/AuthContext", () => ({
  useAuth: () => ({ user: { id: 1, isLocalProfile: state.local } }),
}));
let cache: ClientReadCache;
let unbind: () => void;
vi.mock("../../lib/webClientCache", () => ({ getWebClientCache: () => cache }));
import { FeedbackPanel } from "./FeedbackPanel";

const available = {
  schema_version: 1,
  backend_version: null,
  features: { feedback: { state: "available" } },
};

beforeEach(() => {
  document.documentElement.lang = "en-US";
  state.local = false;
  state.submit.mockReset();
  state.capability.mockReset().mockResolvedValue(available);
  authService.setSessionScope("a");
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope("a");
  unbind = bindClientPolicyAdmission(cache);
});
it("keeps the draft and submission identity after a failed send, then clears only on receipt", async () => {
  state.submit
    .mockRejectedValueOnce(new Error("failed"))
    .mockResolvedValueOnce({ received: true });
  render(<FeedbackPanel />);
  fireEvent.click(await screen.findByRole("button", { name: "Send feedback" }));
  const dialog = within(screen.getByRole("dialog", { name: "Send feedback" }));
  expect(state.submit).not.toHaveBeenCalled();
  expect(
    dialog.getByRole("textbox", { name: "Your feedback" }),
  ).toHaveAccessibleDescription("Max: 5,000 chars · 3 screenshots · 5 MB each");
  fireEvent.change(dialog.getByLabelText("Your feedback"), {
    target: { value: "The button overlaps" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Send feedback" }));
  await dialog.findByRole("alert");
  expect(dialog.getByLabelText("Your feedback")).toHaveValue(
    "The button overlaps",
  );
  document.documentElement.lang = "fr-FR";
  fireEvent.change(dialog.getByLabelText("Add screenshots"), {
    target: { files: [] },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Send feedback" }));
  await dialog.findByRole("status");
  expect(state.submit).toHaveBeenCalledTimes(2);
  expect(state.submit.mock.calls[0][1]).toBe(state.submit.mock.calls[1][1]);
  expect(state.submit.mock.calls[0][0].get("message")).toBe(
    "The button overlaps",
  );
  expect(JSON.parse(state.submit.mock.calls[0][0].get("context")).locale).toBe(
    "en-US",
  );
  expect(state.submit.mock.calls[1][0].get("context")).toBe(
    state.submit.mock.calls[0][0].get("context"),
  );
  expect(dialog.queryByLabelText("Your feedback")).not.toBeInTheDocument();
});
afterEach(() => {
  vi.useRealTimers();
  unbind();
  cache.dispose();
  authService.setSessionScope(null);
  vi.unstubAllGlobals();
});

it("keeps the original HEIC attached on preview failure and removes only its tile", async () => {
  const create = vi.fn(
    (file: Blob) => `blob:feedback-preview-${(file as File).name}`,
  );
  const revoke = vi.fn();
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = create;
      static revokeObjectURL = revoke;
    },
  );
  state.submit
    .mockRejectedValueOnce(
      new ApiError(422, "Invalid image", undefined, {
        code: "feedback.image.invalid",
        retryable: false,
        params: {},
      }),
    )
    .mockResolvedValueOnce({ received: true });

  render(<FeedbackPanel />);
  fireEvent.click(await screen.findByRole("button", { name: "Send feedback" }));
  const dialog = within(screen.getByRole("dialog", { name: "Send feedback" }));
  const input = dialog.getByLabelText("Add screenshots");
  expect(input.getAttribute("accept")?.split(",")).toEqual(
    expect.arrayContaining(["image/heic", "image/heif", ".heic", ".heif"]),
  );
  const file = new File(["raw bytes"], "camera.HEIC"); // Browser-provided type is empty.
  const png = new File(["screenshot"], "dialog.png", { type: "image/png" });
  fireEvent.change(input, { target: { files: [file, png] } });
  fireEvent.error(await dialog.findByRole("img", { name: file.name }));
  const tiles = within(dialog.getByRole("list"));
  expect(tiles.getByText(file.name)).toBeInTheDocument();
  expect(tiles.getByRole("img", { name: png.name })).toBeVisible();

  fireEvent.change(dialog.getByLabelText("Your feedback"), {
    target: { value: "A report" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Send feedback" }));
  expect(await dialog.findByRole("alert")).toHaveTextContent("HEIC/HEIF");
  expect(state.submit.mock.calls[0][0].getAll("screenshots")).toEqual([
    file,
    png,
  ]);
  fireEvent.click(tiles.getByRole("button", { name: "Remove screenshot 1" }));
  expect(tiles.queryByText(file.name)).not.toBeInTheDocument();
  expect(revoke).toHaveBeenCalledWith("blob:feedback-preview-camera.HEIC");

  fireEvent.click(dialog.getByRole("button", { name: "Send feedback" }));
  await dialog.findByRole("status");
  expect(state.submit.mock.calls[1][0].getAll("screenshots")).toEqual([png]);
});

it("removes the previous account draft and hides disabled servers", async () => {
  render(<FeedbackPanel />);
  fireEvent.click(await screen.findByRole("button", { name: "Send feedback" }));
  fireEvent.change(screen.getByLabelText("Your feedback"), {
    target: { value: "Private account draft" },
  });
  act(() => {
    cache.setScope(null);
    cache.setScope("a");
  });
  fireEvent.click(await screen.findByRole("button", { name: "Send feedback" }));
  expect(screen.getByLabelText("Your feedback")).toHaveValue("");
  state.capability.mockResolvedValue({ ...available, features: {} });
  await act(async () => {
    cache.setScope(null);
    cache.setScope("a");
  });
  expect(
    screen.queryByRole("button", { name: "Send feedback" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Reload feedback form" }),
  ).not.toBeInTheDocument();
});

it("keeps the draft but not submission eligibility while the last offer has expired", async () => {
  vi.useFakeTimers();
  await ensureClientCapabilities();
  render(<FeedbackPanel />);
  fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("Your feedback"), {
    target: { value: "Draft" },
  });
  state.capability.mockRejectedValue(new TypeError("blocked"));
  await act(() => vi.advanceTimersByTimeAsync(300_000));
  expect(dialog.getByLabelText("Your feedback")).toHaveValue("Draft");
  expect(dialog.getByRole("button", { name: "Send feedback" })).toBeDisabled();
  state.capability.mockResolvedValue(available);
  await act(async () => {
    await refreshClientCapabilities();
  });
  expect(dialog.getByRole("button", { name: "Send feedback" })).toBeEnabled();
  expect(state.submit).not.toHaveBeenCalled();
});

it("silently recovers feedback without a reload control or resubmission", async () => {
  vi.useFakeTimers();
  state.capability.mockRejectedValueOnce(new Error("offline"));
  await act(async () => {
    render(<FeedbackPanel />);
  });
  expect(
    screen.queryByRole("button", { name: "Reload feedback form" }),
  ).toBeNull();
  expect(screen.queryByRole("button", { name: "Send feedback" })).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(2_300));
  expect(screen.getByRole("button", { name: "Send feedback" })).toBeEnabled();
  expect(state.submit).not.toHaveBeenCalled();
});

it("does not probe the feedback service for Local-Only profiles", () => {
  state.local = true;
  render(<FeedbackPanel />);
  expect(state.capability).not.toHaveBeenCalled();
  expect(
    screen.queryByRole("button", { name: "Send feedback" }),
  ).not.toBeInTheDocument();
});
