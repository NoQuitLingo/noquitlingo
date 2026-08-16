import { useState } from "react";

import {
  LoginSurface,
  type LoginSurfaceAccount,
  type LoginSurfaceState,
} from "../../features/auth/LoginSurface";

const meta = {
  title: "Patterns/Mobile/Login",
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
  backendBaseUrl: "",
  backendOverrideEnabled: false,
  connectionError: null,
  connectionOpen: false,
  email: "learner@example.com",
  error: null,
  loading: false,
  mode: "normal",
  password: "storybook-password",
  savedAccounts: [],
  savedAccountsOpen: false,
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
        openAccountManager: () => {},
        openRegistration: () => {},
        selectBackendMode: (backendOverrideEnabled) =>
          setState((current) => ({
            ...current,
            backendOverrideEnabled,
            connectionError: null,
          })),
        submit: () => {},
        toggleConnection: () =>
          setState((current) => ({
            ...current,
            connectionOpen: !current.connectionOpen,
          })),
        toggleSavedAccounts: () =>
          setState((current) => ({
            ...current,
            savedAccountsOpen: !current.savedAccountsOpen,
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
          "Invalid backend URL. Use an origin like https://your-domain.com",
        connectionOpen: true,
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
        savedAccounts,
        savedAccountsOpen: true,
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
        connectionOpen: true,
        email: "another-account-with-a-long-address@example.com",
        mode: "add-account",
        savedAccounts,
        savedAccountsOpen: true,
      }}
    />
  ),
};
