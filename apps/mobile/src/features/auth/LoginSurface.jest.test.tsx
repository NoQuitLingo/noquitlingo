import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { Modal } from "react-native";

import {
  LoginSurface,
  type LoginSurfaceActions,
  type LoginSurfaceState,
} from "./LoginSurface";

jest.mock("lucide-react-native", () => ({
  Settings2: "Settings2",
  X: "X",
}));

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
  password: "password",
  savedAccounts: [],
  savedAccountError: null,
  switchingAccountId: null,
};

function createActions(): jest.Mocked<LoginSurfaceActions> {
  return {
    changeBackendBaseUrl: jest.fn(),
    changeEmail: jest.fn(),
    changePassword: jest.fn(),
    closeAdvanced: jest.fn(),
    openAccountManager: jest.fn(),
    openAdvanced: jest.fn(),
    openRegistration: jest.fn(),
    selectBackendMode: jest.fn(),
    submit: jest.fn(),
    useSavedAccount: jest.fn(),
  };
}

describe("LoginSurface", () => {
  it("keeps branding and advanced controls out of the top login content", () => {
    const actions = createActions();

    render(<LoginSurface actions={actions} state={baseState} />);

    expect(screen.queryByText("LumoraLingo")).toBeNull();
    expect(screen.getByText("LumoraLingo English Platform")).toBeTruthy();
    expect(screen.queryByText("Advanced sign-in options")).toBeNull();
    expect(screen.queryByText("Connection Mode")).toBeNull();

    fireEvent.press(screen.getByLabelText("Open advanced sign-in options"));
    expect(actions.openAdvanced).toHaveBeenCalledTimes(1);
  });

  it("keeps account and backend actions inside the advanced modal", () => {
    const actions = createActions();

    const rendered = render(
      <LoginSurface
        actions={actions}
        state={{
          ...baseState,
          advancedOpen: true,
          savedAccounts: [
            {
              backendBaseUrl: "https://reader.example.com",
              email: "reader@example.com",
              id: "reader",
            },
          ],
          savedAccountError: "Saved session expired.",
        }}
      />,
    );

    expect(screen.getByText("Advanced sign-in options")).toBeTruthy();
    expect(screen.getByText("Saved session expired.")).toBeTruthy();
    expect(screen.getByText("Connection Mode")).toBeTruthy();

    fireEvent.press(screen.getByLabelText("Use reader@example.com"));
    expect(actions.useSavedAccount).toHaveBeenCalledWith("reader");

    fireEvent.press(screen.getByRole("radio", { name: "Custom" }));
    expect(actions.selectBackendMode).toHaveBeenCalledWith(true);

    fireEvent.press(screen.getByLabelText("Close advanced sign-in options"));
    fireEvent.press(screen.getByTestId("advanced-sign-in-backdrop"));
    rendered.UNSAFE_getByType(Modal).props.onRequestClose();
    expect(actions.closeAdvanced).toHaveBeenCalledTimes(3);
  });
});
