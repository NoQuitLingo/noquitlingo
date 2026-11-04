import { useState } from "react";

import {
  LoginSurface,
  type LoginSurfaceAccount,
  type LoginSurfaceState,
} from "../../features/auth/LoginSurface";

const meta = {
  title: "Patterns/Mobile/Login",
  parameters: { layout: "fullscreen" },
};

export default meta;

const savedAccounts: LoginSurfaceAccount[] = [
  {
    id: "account-1",
    email: "admin@test.com",
    backendBaseUrl: "https://api.lumoralingo.local",
  },
  {
    id: "account-2",
    email: "learner@example.com",
    backendBaseUrl: "https://staging.lumoralingo.local",
  },
  {
    id: "account-3",
    email: "workplace-listening-practice@example.com",
    backendBaseUrl: "https://english-learning.internal.example.com",
  },
  {
    id: "account-4",
    email: "self-hosted-reader@example.com",
    backendBaseUrl: "https://lumoralingo.home.example.net",
  },
];

const baseState: LoginSurfaceState = {
  activeSavedAccountId: null,
  advancedOpen: false,
  backendBaseUrl: "",
  backendOverrideEnabled: false,
  connectionError: null,
  email: "learner@example.com",
  error: null,
  loading: false,
  mode: "normal",
  password: "storybook-password",
  reviewOptionsForError: false,
  savedAccounts: [],
  savedAccountError: null,
  switchingAccountId: null,
};

function LoginFixture({ initialState }: { initialState: LoginSurfaceState }) {
  const [state, setState] = useState(initialState);

  return (
    <LoginSurface
      state={state}
      actions={{
        changeBackendBaseUrl: (backendBaseUrl) =>
          setState((current) => ({
            ...current,
            backendBaseUrl,
            connectionError: null,
          })),
        changeEmail: (email) => setState((current) => ({ ...current, email })),
        changePassword: (password) =>
          setState((current) => ({ ...current, password })),
        closeAdvanced: () =>
          setState((current) => ({ ...current, advancedOpen: false })),
        openAccountManager: () => {},
        openAdvanced: () =>
          setState((current) => ({ ...current, advancedOpen: true })),
        openRegistration: () => {},
        selectBackendMode: (backendOverrideEnabled) =>
          setState((current) => ({
            ...current,
            backendOverrideEnabled,
            connectionError: null,
          })),
        submit: () =>
          setState((current) => ({
            ...current,
            error: null,
            loading: false,
            reviewOptionsForError: false,
          })),
        useSavedAccount: (switchingAccountId) =>
          setState((current) => ({ ...current, switchingAccountId })),
      }}
    />
  );
}

export const NormalLogin = {
  render: () => <LoginFixture initialState={baseState} />,
};

export const AddAccountMode = {
  render: () => (
    <LoginFixture
      initialState={{
        ...baseState,
        activeSavedAccountId: "account-1",
        email: "second@example.com",
        mode: "add-account",
        password: "",
        savedAccounts: savedAccounts.slice(0, 2),
      }}
    />
  ),
};

export const CredentialError = {
  render: () => (
    <LoginFixture
      initialState={{
        ...baseState,
        error: "Invalid email address or password",
      }}
    />
  ),
};

export const LoginInProgress = {
  render: () => <LoginFixture initialState={{ ...baseState, loading: true }} />,
};

export const ConnectionErrorPanel = {
  render: () => (
    <LoginFixture
      initialState={{
        ...baseState,
        backendBaseUrl: "https://mobile-lab.invalid/api",
        backendOverrideEnabled: true,
        connectionError:
          "Enter a server address such as https://learn.example.com, without /api.",
        advancedOpen: true,
      }}
    />
  ),
};

export const SavedAccountsCollapsed = {
  render: () => (
    <LoginFixture
      initialState={{
        ...baseState,
        activeSavedAccountId: "account-1",
        savedAccounts,
      }}
    />
  ),
};

export const SavedAccountsExpanded = {
  render: () => (
    <LoginFixture
      initialState={{
        ...baseState,
        activeSavedAccountId: "account-1",
        advancedOpen: true,
        savedAccounts,
        switchingAccountId: "account-3",
      }}
    />
  ),
};

export const ExpandedPanelsLongPage = {
  render: () => (
    <LoginFixture
      initialState={{
        ...baseState,
        activeSavedAccountId: "account-1",
        backendBaseUrl:
          "https://a-long-self-hosted-lumoralingo-origin.internal.example.com",
        backendOverrideEnabled: true,
        advancedOpen: true,
        email: "another-account-with-a-long-address@example.com",
        mode: "add-account",
        savedAccounts,
      }}
    />
  ),
};

export const NormalLoginDark = {
  ...NormalLogin,
  parameters: { theme: "dark", layout: "fullscreen" },
};
export const AddAccountModeDark = {
  ...AddAccountMode,
  parameters: { theme: "dark", layout: "fullscreen" },
};
export const CredentialErrorDark = {
  ...CredentialError,
  parameters: { theme: "dark", layout: "fullscreen" },
};
export const LoginInProgressDark = {
  ...LoginInProgress,
  parameters: { theme: "dark", layout: "fullscreen" },
};
export const ConnectionErrorPanelDark = {
  ...ConnectionErrorPanel,
  parameters: { theme: "dark", layout: "fullscreen" },
};
export const SavedAccountsCollapsedDark = {
  ...SavedAccountsCollapsed,
  parameters: { theme: "dark", layout: "fullscreen" },
};
export const SavedAccountsExpandedDark = {
  ...SavedAccountsExpanded,
  parameters: { theme: "dark", layout: "fullscreen" },
};
export const ExpandedPanelsLongPageDark = {
  ...ExpandedPanelsLongPage,
  parameters: { theme: "dark", layout: "fullscreen" },
};
