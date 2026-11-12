import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ExtensionAuthorizationPage from "./ExtensionAuthorizationPage";
import {
  extensionAuthorizationPath,
  extensionContinuation,
  readExtensionTransaction,
  startExtensionTransaction,
  validateExtensionRedirect,
} from "./extensionAuthorization";

const mocks = vi.hoisted(() => ({
  authenticated: false,
  scope: "account-a",
  isCurrent: true,
  verified: true,
  backend: "",
  admission: vi.fn(),
  access: vi.fn(),
  leave: vi.fn(),
}));
vi.mock("../../context/AuthContext", () => ({
  useAuth: () => ({
    loading: false,
    isAuthenticated: mocks.authenticated,
    user: mocks.authenticated
      ? { id: 1, email: "reader@example.com", is_verified: mocks.verified }
      : null,
  }),
}));
vi.mock("../../api/auth", () => ({
  getAuthSessionScope: () => mocks.scope,
  subscribeAuthSessionScope: () => () => {},
  getAuthBaseUrl: () => mocks.backend,
  getAccessToken: mocks.access,
  getCurrentUserWithAdmission: mocks.admission,
}));
vi.mock("../../components/layout/EmailVerificationGate", () => ({
  EmailVerificationGate: () => <p>Verify your email</p>,
}));
vi.mock("./extensionAuthorization", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./extensionAuthorization")>()),
  leaveForExtension: mocks.leave,
}));
const callback = `https://${"a".repeat(32)}.chromiumapp.org/oauth/callback`;
const state = "s".repeat(32);
const params = new URLSearchParams({
  client_id: "extension-test",
  redirect_uri: callback,
  response_type: "code",
  state,
  code_challenge: "c".repeat(43),
  code_challenge_method: "S256",
});
const context = () => ({
  request_token: "signed-request",
  expires_at: Math.floor(Date.now() / 1000) + 900,
  cancel_url: `${callback}?error=access_denied&state=${state}`,
});
const result = () => ({
  redirect_url: `${callback}?code=${"c".repeat(43)}&state=${state}`,
});
let fetchMock: ReturnType<typeof vi.fn>;
async function transaction() {
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(context())));
  return startExtensionTransaction(`?${params}`, new AbortController().signal);
}
function CurrentLocation() {
  const location = useLocation();
  return (
    <output data-testid="location">{location.search + location.hash}</output>
  );
}
function page(handle: string) {
  return (
    <MemoryRouter initialEntries={[extensionAuthorizationPath(handle)]}>
      <Routes>
        <Route
          path="/auth/extension/authorize"
          element={<ExtensionAuthorizationPage />}
        />
        <Route path="/login" element={<p>Sign-in form</p>} />
      </Routes>
    </MemoryRouter>
  );
}
beforeEach(() => {
  sessionStorage.clear();
  mocks.authenticated = false;
  mocks.scope = "account-a";
  mocks.isCurrent = true;
  mocks.verified = true;
  mocks.backend = "";
  mocks.leave.mockReset();
  mocks.access.mockReset().mockResolvedValue("website-access");
  mocks.admission.mockReset().mockImplementation(async () => ({
    user: {
      id: 1,
      email: "reader@example.com",
      is_verified: mocks.verified,
      email_verification_required: true,
    },
    isCurrent: () => mocks.isCurrent,
  }));
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("extension authorization", () => {
  it("retains only the opaque window marker during the initial request URL rewrite", async () => {
    vi.stubGlobal("location", new URL("https://website.example/"));
    mocks.backend = "https://other-backend.example";
    const marker = "#extension-window=6d51eeeb-6ee1-4774-9d26-b58f17c0370a";
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(context())));
    render(
      <MemoryRouter
        initialEntries={[`/auth/extension/authorize?${params}${marker}`]}
      >
        <CurrentLocation />
        <Routes>
          <Route
            path="/auth/extension/authorize"
            element={<ExtensionAuthorizationPage />}
          />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByRole("link", { name: "Sign in" });
    const location = screen.getByTestId("location").textContent!;
    expect(location).toMatch(/^\?transaction=[a-f0-9-]{36}#extension-window=/);
    expect(location.endsWith(marker)).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      `https://website.example/api/auth/extension/authorization-context?${params}`,
      expect.anything(),
    );
    const handle = new URLSearchParams(location.split("#")[0]).get(
      "transaction",
    )!;
    expect(readExtensionTransaction(handle)).not.toBeNull();
    expect(
      extensionAuthorizationPath(handle, "#extension-window=not-a-uuid"),
    ).toBe(`/auth/extension/authorize?transaction=${handle}`);
  });

  it("keeps a tab-local continuation through login and validates the callback binding", async () => {
    const handle = await transaction();
    expect(
      extensionContinuation(`?extension=${handle}`)?.transaction?.request_token,
    ).toBe("signed-request");
    expect(
      extensionContinuation("?extension=https://evil.example")?.transaction,
    ).toBeNull();
    render(page(handle));
    const link = await screen.findByRole("link", { name: "Sign in" });
    expect(link).toHaveAttribute(
      "href",
      `/login?mode=add-account&extension=${handle}`,
    );
    const saved = readExtensionTransaction(handle)!;
    expect(validateExtensionRedirect(saved, result().redirect_url)).toBe(
      result().redirect_url,
    );
    expect(() =>
      validateExtensionRedirect(
        saved,
        result().redirect_url.replace(state, "x".repeat(32)),
      ),
    ).toThrow();
    expect(() =>
      validateExtensionRedirect(
        saved,
        result().redirect_url.replace("chromiumapp.org", "example.com"),
      ),
    ).toThrow();
  });

  it("requires explicit confirmation, then sends only website bearer authority and clears the transaction", async () => {
    const handle = await transaction();
    mocks.authenticated = true;
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(result())));
    render(page(handle));
    expect(await screen.findByText("reader@example.com")).toBeVisible();
    expect(
      screen.queryByRole("link", { name: "Use another account" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeVisible();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await userEvent.click(
      screen.getByRole("button", { name: "Connect extension" }),
    );
    await waitFor(() =>
      expect(mocks.leave).toHaveBeenCalledWith(result().redirect_url),
    );
    expect(fetchMock).toHaveBeenLastCalledWith(
      new URL("/api/auth/extension/authorize", globalThis.location.href).href,
      expect.objectContaining({
        credentials: "omit",
        redirect: "error",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer website-access",
        },
        body: JSON.stringify({ request_token: "signed-request" }),
      }),
    );
    expect(readExtensionTransaction(handle)).toBeNull();
  });

  it("cancels without granting or changing the website login", async () => {
    const handle = await transaction();
    render(page(handle));
    await userEvent.click(
      await screen.findByRole("button", { name: "Cancel" }),
    );
    expect(mocks.leave).toHaveBeenCalledWith(context().cancel_url);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(readExtensionTransaction(handle)).toBeNull();
  });

  it("drops an approval response after the account runtime retires", async () => {
    const handle = await transaction();
    mocks.authenticated = true;
    let finish!: (response: Response) => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    render(page(handle));
    await screen.findByText("reader@example.com");
    await userEvent.click(
      screen.getByRole("button", { name: "Connect extension" }),
    );
    mocks.isCurrent = false;
    await act(async () => finish(new Response(JSON.stringify(result()))));
    expect(mocks.leave).not.toHaveBeenCalled();
  });

  it("requires email verification before offering approval", async () => {
    const handle = await transaction();
    mocks.authenticated = true;
    mocks.verified = false;
    render(page(handle));
    expect(await screen.findByText("Verify your email")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Connect extension" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeVisible();
  });

  it("does not forward another server's credentials", async () => {
    const handle = await transaction();
    mocks.authenticated = true;
    mocks.backend = "https://different.example";
    render(page(handle));
    expect(await screen.findByRole("link", { name: "Sign in" })).toBeVisible();
    expect(mocks.admission).not.toHaveBeenCalled();
    expect(mocks.access).not.toHaveBeenCalled();
  });

  it("shows an expired-request error without redirecting or fetching", async () => {
    render(page("expired"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "invalid or has expired",
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.leave).not.toHaveBeenCalled();
  });
});
