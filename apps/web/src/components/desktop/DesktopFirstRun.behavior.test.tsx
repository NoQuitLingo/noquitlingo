import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { ToastProvider } from "../ui/Toast";
import DesktopFirstRun from "./DesktopFirstRun";

const { chooseCloud, chooseSelfHosted } = vi.hoisted(() => ({
  chooseCloud: vi.fn(),
  chooseSelfHosted: vi.fn(),
}));

vi.mock("../../context/DesktopRuntimeContext", () => ({
  useDesktopRuntime: () => ({
    chooseCloud,
    chooseSelfHosted,
    cloudChoiceAvailable: true,
  }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("offers Cloud and self-hosted setup without a Local-Only entrance", async () => {
  chooseCloud.mockResolvedValue(true);
  const user = userEvent.setup();
  render(
    <ToastProvider>
      <DesktopFirstRun />
    </ToastProvider>,
  );

  expect(
    screen.queryByText("Keep everything on this computer"),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByText(/start with a profile on this computer/i),
  ).not.toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Server address" })).toBeVisible();
  await user.click(
    screen.getByRole("button", { name: /Use LumoraLingo Cloud/ }),
  );
  expect(chooseCloud).toHaveBeenCalledOnce();
});

it("keeps first-run setup open for a non-backend origin and admits a working retry", async () => {
  const fixture = "http://127.0.0.1:1234";
  const backend = "http://127.0.0.1:5678";
  const path = "/api/auth/registration-status";
  const fetchRegistration = vi.fn(async (url: string) => {
    if (url === fixture + path) return new Response(null, { status: 404 });
    if (url === backend + path) {
      return new Response(JSON.stringify({ registration_allowed: false }));
    }
    throw new Error("Unexpected first-run request");
  });
  vi.stubGlobal("fetch", fetchRegistration);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  chooseSelfHosted.mockResolvedValue(true);
  const user = userEvent.setup();
  render(
    <ToastProvider>
      <DesktopFirstRun />
    </ToastProvider>,
  );
  const address = screen.getByRole("textbox", { name: "Server address" });
  const connect = screen.getByRole("button", { name: "Connect to my server" });
  const notices = screen.getByRole("region", { name: "Notifications" });

  await user.type(address, fixture);
  await user.click(connect);

  expect(await within(notices).findByRole("alert")).toHaveTextContent(
    "Couldn't connect. Check the server address.",
  );
  expect(address).toHaveValue(fixture);
  expect(connect).toBeEnabled();
  expect(chooseSelfHosted).not.toHaveBeenCalled();

  await user.clear(address);
  await user.type(address, backend + "/");
  await user.click(connect);

  await waitFor(() => expect(chooseSelfHosted).toHaveBeenCalledWith(backend));
  expect(within(notices).queryByRole("alert")).not.toBeInTheDocument();
});
