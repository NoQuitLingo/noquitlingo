import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@lumoralingo/api";
const state = vi.hoisted(() => ({
  submit: vi.fn(),
  capability: vi.fn(),
  epoch: 1,
  local: false,
  current: true,
}));
vi.mock("@lumoralingo/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lumoralingo/api")>()),
  authService: {
    getSessionScope: () => "a",
    captureRuntimeGuard: () => () => state.current,
  },
  feedbackApi: { submit: state.submit, capability: state.capability },
}));
vi.mock("@lumoralingo/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lumoralingo/shared")>()),
  useCacheAdmission: () => ({ epoch: state.epoch }),
}));
vi.mock("../../context/AuthContext", () => ({
  useAuth: () => ({ user: { id: 1, isLocalProfile: state.local } }),
}));
vi.mock("../../lib/webClientCache", () => ({ getWebClientCache: () => null }));
import { FeedbackPanel } from "./FeedbackPanel";

beforeEach(() => {
  document.documentElement.lang = "en-US";
  state.epoch = 1;
  state.local = false;
  state.current = true;
  state.submit.mockReset();
  state.capability.mockReset().mockResolvedValue({ enabled: true });
});
it("keeps the draft and submission identity after a failed send, then clears only on receipt", async () => {
  state.submit
    .mockRejectedValueOnce(new Error("failed"))
    .mockResolvedValueOnce({ received: true });
  render(<FeedbackPanel />);
  fireEvent.click(await screen.findByRole("button", { name: "Send feedback" }));
  const dialog = within(screen.getByRole("dialog", { name: "Send feedback" }));
  expect(state.submit).not.toHaveBeenCalled();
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
  vi.unstubAllGlobals();
});

it("keeps the original HEIC attached when preview fails and lets the user remove it", async () => {
  const create = vi.fn(() => "blob:feedback-preview");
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
  fireEvent.change(input, { target: { files: [file] } });
  fireEvent.error(await dialog.findByRole("img", { name: file.name }));
  expect(dialog.getByText(file.name)).toBeInTheDocument();

  fireEvent.change(dialog.getByLabelText("Your feedback"), {
    target: { value: "A report" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Send feedback" }));
  expect(await dialog.findByRole("alert")).toHaveTextContent("HEIC/HEIF");
  expect(state.submit.mock.calls[0][0].get("screenshots")).toEqual(file);
  fireEvent.click(dialog.getByRole("button", { name: "Remove screenshot 1" }));
  expect(dialog.queryByText(file.name)).not.toBeInTheDocument();
  expect(revoke).toHaveBeenCalledWith("blob:feedback-preview");

  fireEvent.click(dialog.getByRole("button", { name: "Send feedback" }));
  await dialog.findByRole("status");
  expect(state.submit.mock.calls[1][0].has("screenshots")).toBe(false);
});

it("removes the previous account draft and hides disabled servers", async () => {
  const view = render(<FeedbackPanel />);
  fireEvent.click(await screen.findByRole("button", { name: "Send feedback" }));
  fireEvent.change(screen.getByLabelText("Your feedback"), {
    target: { value: "Private account draft" },
  });
  state.epoch++;
  view.rerender(<FeedbackPanel />);
  fireEvent.click(await screen.findByRole("button", { name: "Send feedback" }));
  expect(screen.getByLabelText("Your feedback")).toHaveValue("");
  state.epoch++;
  state.capability.mockResolvedValue({ enabled: false });
  await act(async () => view.rerender(<FeedbackPanel />));
  expect(
    screen.queryByRole("button", { name: "Send feedback" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Reload feedback form" }),
  ).not.toBeInTheDocument();
});

it("retries an unavailable capability without exposing the form until it is admitted", async () => {
  let checked!: () => void;
  state.capability
    .mockRejectedValueOnce(new Error("offline"))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          checked = () => resolve({ enabled: true });
        }),
    );
  render(<FeedbackPanel />);
  const reload = await screen.findByRole("button", {
    name: "Reload feedback form",
  });
  expect(
    screen.queryByRole("button", { name: "Send feedback" }),
  ).not.toBeInTheDocument();
  fireEvent.click(reload);
  expect(reload).toBeDisabled();
  expect(reload).toHaveAttribute("aria-busy", "true");
  expect(screen.queryByLabelText("Your feedback")).not.toBeInTheDocument();
  await act(async () => checked());
  expect(
    screen.queryByRole("button", { name: "Reload feedback form" }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Send feedback" })).toBeEnabled();
});

it("does not probe the feedback service for Local-Only profiles", () => {
  state.local = true;
  render(<FeedbackPanel />);
  expect(state.capability).not.toHaveBeenCalled();
  expect(
    screen.queryByRole("button", { name: "Send feedback" }),
  ).not.toBeInTheDocument();
});
