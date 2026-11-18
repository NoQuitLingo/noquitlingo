import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import LocalRecoveryControls from "./LocalRecoveryControls";

const actions = vi.hoisted(() => ({ create: vi.fn(), restore: vi.fn() }));
vi.mock("../../utils/desktopBridge", () => ({
  createDesktopLocalRecoveryArchive: actions.create,
  restoreDesktopLocalRecoveryArchive: actions.restore,
}));
beforeEach(() => {
  vi.resetAllMocks();
  actions.create.mockResolvedValue({ status: "completed" });
  actions.restore.mockResolvedValue({ status: "cancelled" });
});

it("creates an archive through the no-path native action", async () => {
  render(<LocalRecoveryControls />);
  fireEvent.click(
    screen.getByRole("button", { name: "Create recovery archive" }),
  );
  await screen.findByText("Recovery archive saved.");
  expect(actions.create).toHaveBeenCalledWith();
  expect(actions.restore).not.toHaveBeenCalled();
});

it("keeps cancelled restoration silent and permits another explicit attempt", async () => {
  render(<LocalRecoveryControls />);
  const button = screen.getByRole("button", {
    name: "Restore recovery archive",
  });
  fireEvent.click(button);
  await waitFor(() => expect(button).not.toBeDisabled());
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
  fireEvent.click(button);
  await waitFor(() => expect(actions.restore).toHaveBeenCalledTimes(2));
});

it("disables both actions until the native operation finishes", async () => {
  let finish!: (value: { status: string }) => void;
  actions.create.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  render(<LocalRecoveryControls />);
  fireEvent.click(
    screen.getByRole("button", { name: "Create recovery archive" }),
  );
  expect(
    screen
      .getAllByRole("button")
      .every((button) => (button as HTMLButtonElement).disabled),
  ).toBe(true);
  fireEvent.click(
    screen.getByRole("button", { name: "Restore recovery archive" }),
  );
  expect(actions.restore).not.toHaveBeenCalled();
  await act(async () => finish({ status: "completed" }));
  expect(
    screen
      .getAllByRole("button")
      .every((button) => !(button as HTMLButtonElement).disabled),
  ).toBe(true);
});

it("uses safe failure copy and preserves a direct retry action", async () => {
  actions.create.mockRejectedValueOnce(
    new Error("C:\\private\\database.sqlite secret"),
  );
  render(<LocalRecoveryControls />);
  fireEvent.click(
    screen.getByRole("button", { name: "Create recovery archive" }),
  );
  await screen.findByText(/Check the selected file/);
  expect(document.body.textContent).not.toMatch(
    /private|secret|database.sqlite/,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Create recovery archive" }),
  );
  await screen.findByText("Recovery archive saved.");
});

it("does not invoke a worker for an unsupported runtime", () => {
  render(<LocalRecoveryControls disabled />);
  fireEvent.click(
    screen.getByRole("button", { name: "Create recovery archive" }),
  );
  expect(actions.create).not.toHaveBeenCalled();
  expect(screen.getByRole("status")).toHaveTextContent(
    "app-managed Local-Only",
  );
});
