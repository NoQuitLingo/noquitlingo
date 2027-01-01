import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authService, MAX_AVATAR_FILE_BYTES } from "@noquitlingo/api";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@noquitlingo/shared/client-cache";
import { I18nProvider } from "@noquitlingo/i18n/react";
import { createTestI18nRuntime } from "@noquitlingo/i18n/testing";

import { AccountMenu } from "./AccountMenu";

const {
  mockActivateAccountById,
  mockActiveAccount,
  mockGetCurrentUser,
  mockLogout,
  mockRemoveAccountProfile,
  mockUploadAvatar,
  mockSetUser,
  mockUser,
} = vi.hoisted(() => ({
  mockUploadAvatar: vi.fn(),
  mockSetUser: vi.fn(),
  mockActiveAccount: {
    id: "active-account",
    email: "ada@example.com",
    backendBaseUrl: "http://127.0.0.1:8000",
  },
  mockUser: {
    username: "Ada",
    email: "ada@example.com",
    avatar_url: null as string | null,
    isLocalProfile: false,
  },
  mockActivateAccountById: vi.fn(),
  mockGetCurrentUser: vi.fn(),
  mockLogout: vi.fn().mockResolvedValue(undefined),
  mockRemoveAccountProfile: vi.fn(() => ({
    activeAccountId: null,
    accounts: [],
    tokensByAccountId: {},
  })),
}));

vi.mock("../../context/AuthContext", () => ({
  useAuth: () => ({
    user: mockUser,
    logout: mockLogout,
    setUser: mockSetUser,
  }),
}));

vi.mock("../../auth/accountProfiles", () => ({
  readAccountRegistry: () => ({
    activeAccountId: "active-account",
    accounts: [
      mockActiveAccount,
      {
        id: "other-account",
        email: "other@example.com",
        backendBaseUrl: "https://api.example.com",
      },
    ],
    tokensByAccountId: {},
  }),
  removeAccountProfile: mockRemoveAccountProfile,
}));

vi.mock("../../api/auth", () => ({
  activateAccountById: mockActivateAccountById,
  changePassword: vi.fn(),
  getAuthSessionScope: () => authService.getSessionScope(),
  getCurrentUser: mockGetCurrentUser,
  initializeAuthBaseUrlFromStorage: vi.fn(),
  removeAccountById: mockRemoveAccountProfile,
  uploadAvatar: mockUploadAvatar,
  fetchProtectedAvatar: vi
    .fn()
    .mockRejectedValue(new Error("No avatar fixture")),
}));

let cache: ClientReadCache;
vi.mock("../../lib/webClientCache", () => ({ getWebClientCache: () => cache }));

beforeEach(() => {
  cache = new ClientReadCache(createMemoryCacheStorage());
  authService.invalidateRuntime();
  authService.setSessionScope("active-account");
  cache.setScope("active-account");
  mockActiveAccount.backendBaseUrl = "http://127.0.0.1:8000";
  mockUploadAvatar.mockReset();
  mockSetUser.mockReset();
  mockLogout.mockClear();
  mockRemoveAccountProfile.mockClear();
  Object.assign(mockUser, {
    username: "Ada",
    email: "ada@example.com",
    avatar_url: null,
    isLocalProfile: false,
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  cache.dispose();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function activate(scope: string) {
  authService.setSessionScope(scope);
  cache.setScope(scope);
}

function renderSettings() {
  return render(
    <MemoryRouter>
      <AccountMenu mode="settings" />
    </MemoryRouter>,
  );
}

function chooseAvatar(
  container: HTMLElement,
  file = new File(["avatar"], "avatar.webp", { type: "image/webp" }),
) {
  fireEvent.click(screen.getByLabelText("Account avatar"));
  const input =
    container.querySelector<HTMLInputElement>('input[type="file"]')!;
  fireEvent.change(input, { target: { files: [file] } });
  return input;
}

it.each(["settings", "menu"] as const)(
  "omits the active Cloud host but keeps saved server labels in Desktop %s",
  (mode) => {
    vi.stubGlobal("noQuitLingoDesktop", {});
    mockActiveAccount.backendBaseUrl = "https://api.noquitlingo.net";
    render(
      <MemoryRouter>
        <AccountMenu mode={mode} />
      </MemoryRouter>,
    );

    expect(screen.getByText("ada@example.com")).toBeVisible();
    expect(screen.queryByText(/api\.noquitlingo\.net/)).not.toBeInTheDocument();
    expect(screen.getByText(/api\.example\.com/)).toBeVisible();
  },
);

describe("AccountMenu compact logout", () => {
  it("signs out without removing the saved account", async () => {
    render(
      <MemoryRouter>
        <AccountMenu mode="menu" />
      </MemoryRouter>,
    );
    await userEvent.click(screen.getByRole("menuitem", { name: "Log out" }));
    expect(mockLogout).toHaveBeenCalledOnce();
    expect(mockRemoveAccountProfile).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("keeps removal as a separate confirmed action", async () => {
    render(
      <MemoryRouter>
        <AccountMenu mode="menu" />
      </MemoryRouter>,
    );
    await userEvent.click(
      screen.getByRole("menuitem", {
        name: "Remove active account from this device",
      }),
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(mockLogout).not.toHaveBeenCalled();
    expect(mockRemoveAccountProfile).not.toHaveBeenCalled();
  });
});

describe("AccountMenu settings mode", () => {
  beforeEach(() => {
    mockActivateAccountById.mockClear();
    mockGetCurrentUser.mockReset();
    mockGetCurrentUser.mockResolvedValue({
      username: "Other",
      email: "other@example.com",
    });
  });

  it("uses the native settings account layout for a self-hosted Desktop account", () => {
    vi.stubGlobal("noQuitLingoDesktop", {});
    renderSettings();

    expect(screen.getByLabelText("Account avatar")).toHaveTextContent("A");
    expect(screen.getByText("Ada")).toBeInTheDocument();
    expect(screen.getByText("127.0.0.1")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Account Actions" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Change Password" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Add Account" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Log out" })).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Saved Accounts" }),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText("Switch to other@example.com"),
    ).toBeInTheDocument();
    expect(
      screen.queryByLabelText("Switch to ada@example.com"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Remove other@example.com from this device",
      }),
    ).toHaveTextContent("");
  });

  it("renders account actions in Simplified Chinese", async () => {
    const runtime = await createTestI18nRuntime("zh-CN");
    render(
      <I18nProvider runtime={runtime}>
        <MemoryRouter>
          <AccountMenu mode="settings" />
        </MemoryRouter>
      </I18nProvider>,
    );

    expect(
      screen.getByRole("heading", { name: "账号操作" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "修改密码" }),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText("切换到 other@example.com"),
    ).toBeInTheDocument();
  });

  it("switches accounts by tapping a saved account row", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <AccountMenu mode="settings" />
      </MemoryRouter>,
    );

    await user.click(screen.getByLabelText("Switch to other@example.com"));

    expect(mockActivateAccountById).toHaveBeenCalledWith("other-account");
  });
});

describe("AccountMenu avatar selection ownership", () => {
  it("uploads the selected file and publishes only the current profile", async () => {
    const pending = deferred<unknown>();
    mockUploadAvatar.mockReturnValue(pending.promise);
    const view = renderSettings();
    const input = chooseAvatar(view.container);
    expect(input.value).toBe("");
    expect(mockUploadAvatar).toHaveBeenCalledOnce();
    const [form, options] = mockUploadAvatar.mock.calls[0];
    expect(form.get("file").name).toBe("avatar.webp");
    expect(options.signal.aborted).toBe(false);
    expect(screen.getByLabelText("Account avatar")).toBeDisabled();
    const nextUser = {
      ...mockUser,
      avatar_url: "/api/auth/avatars/11111111-1111-4111-8111-111111111111",
    };
    await act(async () => {
      pending.resolve(nextUser);
    });
    expect(mockSetUser).toHaveBeenCalledExactlyOnceWith(nextUser);
    expect(screen.getByLabelText("Account avatar")).toBeEnabled();
  });

  it("retains file-size feedback and lets the current selection retry", async () => {
    const view = renderSettings();
    const oversized = new File(["avatar"], "large.webp", {
      type: "image/webp",
    });
    Object.defineProperty(oversized, "size", {
      value: MAX_AVATAR_FILE_BYTES + 1,
    });
    chooseAvatar(view.container, oversized);
    expect(mockUploadAvatar).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toBeInTheDocument();
    mockUploadAvatar.mockResolvedValue(mockUser);
    chooseAvatar(view.container);
    await waitFor(() => expect(mockSetUser).toHaveBeenCalledOnce());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows safe current-upload failure feedback and permits another selection", async () => {
    mockUploadAvatar.mockRejectedValue(
      new Error("private backend path /secret"),
    );
    const view = renderSettings();
    chooseAvatar(view.container);
    await screen.findByRole("alert");
    expect(screen.getByRole("alert")).not.toHaveTextContent("/secret");
    expect(screen.getByLabelText("Account avatar")).toBeEnabled();
    mockUploadAvatar.mockResolvedValue(mockUser);
    chooseAvatar(view.container);
    await waitFor(() => expect(mockSetUser).toHaveBeenCalledOnce());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each(["success", "failure"])(
    "ignores late %s and finally after A -> B -> A while a new upload is pending",
    async (outcome) => {
      const old = deferred<unknown>();
      const current = deferred<unknown>();
      mockUploadAvatar
        .mockReturnValueOnce(old.promise)
        .mockReturnValueOnce(current.promise);
      const view = renderSettings();
      chooseAvatar(view.container);
      const oldSignal = mockUploadAvatar.mock.calls[0][1].signal as AbortSignal;
      await act(async () => {
        activate("other-account");
        activate("active-account");
      });
      expect(oldSignal.aborted).toBe(true);
      expect(screen.getByLabelText("Account avatar")).toBeEnabled();
      chooseAvatar(view.container);
      expect(mockUploadAvatar).toHaveBeenCalledTimes(2);
      await act(async () => {
        if (outcome === "success") old.resolve({ username: "Stale" });
        else old.reject(new Error("late failure"));
      });
      expect(mockSetUser).not.toHaveBeenCalled();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(screen.getByLabelText("Account avatar")).toBeDisabled();
      expect(mockUploadAvatar.mock.calls[1][1].signal.aborted).toBe(false);
      await act(async () => {
        current.resolve(mockUser);
      });
      expect(mockSetUser).toHaveBeenCalledExactlyOnceWith(mockUser);
      expect(screen.getByLabelText("Account avatar")).toBeEnabled();
    },
  );

  it("does not give a file-picker result from A to the new admission", async () => {
    const view = renderSettings();
    fireEvent.click(screen.getByLabelText("Account avatar"));
    const oldInput =
      view.container.querySelector<HTMLInputElement>('input[type="file"]')!;
    await act(async () => {
      activate("other-account");
      activate("active-account");
    });
    expect(oldInput.isConnected).toBe(false);
    fireEvent.change(oldInput, {
      target: { files: [new File(["old"], "old.webp")] },
    });
    const currentInput =
      view.container.querySelector<HTMLInputElement>('input[type="file"]')!;
    // A change without a picker initiated in this lifetime is not an upload.
    fireEvent.change(currentInput, {
      target: { files: [new File(["old"], "old.webp")] },
    });
    expect(mockUploadAvatar).not.toHaveBeenCalled();
    mockUploadAvatar.mockResolvedValue(mockUser);
    chooseAvatar(view.container);
    await waitFor(() => expect(mockSetUser).toHaveBeenCalledOnce());
  });

  it("binds each picker result to its own input and selection", async () => {
    mockUploadAvatar.mockResolvedValue(mockUser);
    const view = renderSettings();
    fireEvent.click(screen.getByLabelText("Account avatar"));
    const retiredInput =
      view.container.querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.click(screen.getByLabelText("Account avatar"));
    const currentInput =
      view.container.querySelector<HTMLInputElement>('input[type="file"]')!;
    expect(currentInput).not.toBe(retiredInput);
    expect(retiredInput.isConnected).toBe(false);
    fireEvent.change(retiredInput, {
      target: { files: [new File(["old"], "old.webp")] },
    });
    expect(mockUploadAvatar).not.toHaveBeenCalled();
    fireEvent.change(currentInput, {
      target: { files: [new File(["new"], "new.webp")] },
    });
    await waitFor(() => expect(mockSetUser).toHaveBeenCalledOnce());
    expect(mockUploadAvatar.mock.calls[0][0].get("file").name).toBe("new.webp");
  });

  it("does not publish or show an error after unmount", async () => {
    const pending = deferred<unknown>();
    mockUploadAvatar.mockReturnValue(pending.promise);
    const view = renderSettings();
    chooseAvatar(view.container);
    view.unmount();
    expect(mockUploadAvatar.mock.calls[0][1].signal.aborted).toBe(true);
    await act(async () => {
      pending.resolve({ username: "Retired" });
    });
    expect(mockSetUser).not.toHaveBeenCalled();
  });

  it("does not upload for Local-Only or unadmitted accounts", () => {
    cache.setScope(null);
    const view = renderSettings();
    chooseAvatar(view.container);
    expect(mockUploadAvatar).not.toHaveBeenCalled();
    mockUser.isLocalProfile = true;
    view.rerender(
      <MemoryRouter>
        <AccountMenu mode="settings" />
      </MemoryRouter>,
    );
    expect(screen.getByLabelText("Account avatar")).toBeDisabled();
    expect(view.container.querySelector('input[type="file"]')).toBeNull();
  });
});

describe("AccountMenu menu mode", () => {
  it("confirms before signing out and removing the active account", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <AccountMenu />
      </MemoryRouter>,
    );

    expect(screen.getAllByText("ada@example.com")).toHaveLength(1);
    expect(screen.getByText("Local - 127.0.0.1")).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", {
        name: "Remove active account from this device",
      }),
    ).toBeInTheDocument();
    expect(screen.getByText("Switch Account")).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: /^Log out$/ }),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("menuitem", {
        name: "Remove active account from this device",
      }),
    );

    expect(
      screen.getByRole("dialog", {
        name: "Remove account from this device?",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /Your account and synced learning data won’t be deleted\./,
      ),
    ).toBeInTheDocument();
    expect(mockLogout).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Remove" }));

    await waitFor(() => {
      expect(mockLogout).toHaveBeenCalledTimes(1);
      expect(mockRemoveAccountProfile).toHaveBeenCalledWith("active-account");
    });
  });
});
