import React, { StrictMode } from "react";
import { Pressable, Text, View } from "react-native";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react-native";
import {
  useAuthActions,
  useAuthError,
  useAuthLoading,
  useAuthStore,
  useCurrentUser,
  useIsAdmin,
  useIsLoggedIn,
} from "@noquitlingo/store";

function AuthStatus() {
  const user = useCurrentUser();
  const loggedIn = useIsLoggedIn();
  const admin = useIsAdmin();
  const loading = useAuthLoading();
  const error = useAuthError();
  return (
    <View>
      <Text>{user?.username ?? "Signed out"}</Text>
      <Text>{loggedIn ? "Authenticated" : "Anonymous"}</Text>
      <Text>{admin ? "Admin" : "Not admin"}</Text>
      <Text>{loading ? "Loading session" : "Session settled"}</Text>
      <Text>{error ?? "No auth error"}</Text>
    </View>
  );
}

beforeEach(() => {
  useAuthStore.getState()._clearSession();
  useAuthStore.setState(useAuthStore.getInitialState());
});
afterEach(() => {
  cleanup();
  useAuthStore.getState()._clearSession();
  useAuthStore.setState(useAuthStore.getInitialState());
});

describe("real Zustand React subscriptions", () => {
  it("keeps the auth action snapshot stable through state updates and parent rerenders", () => {
    const snapshots: ReturnType<typeof useAuthActions>[] = [];
    function AuthActions() {
      const actions = useAuthActions();
      snapshots.push(actions);
      return (
        <Pressable accessibilityRole="button" onPress={actions.clearError}>
          <Text>Clear auth error</Text>
        </Pressable>
      );
    }
    const tree = () => (
      <StrictMode>
        <AuthActions />
        <AuthStatus />
      </StrictMode>
    );
    const view = render(tree());
    const initialActions = snapshots.at(-1);
    const initialRenders = snapshots.length;
    expect(initialActions?.login).toBe(useAuthStore.getState().login);

    act(() => {
      useAuthStore.setState({ isLoading: true, error: "Login failed" });
    });
    expect(screen.getByText("Login failed")).toBeTruthy();
    expect(screen.getByText("Loading session")).toBeTruthy();
    expect(snapshots).toHaveLength(initialRenders);

    fireEvent.press(screen.getByRole("button", { name: "Clear auth error" }));
    expect(screen.getByText("No auth error")).toBeTruthy();
    expect(snapshots).toHaveLength(initialRenders);

    view.rerender(tree());
    expect(snapshots.at(-1)).toBe(initialActions);

    // The shallow subscription must still notice an actual action replacement.
    const replacement = jest.fn();
    act(() => useAuthStore.setState({ clearError: replacement }));
    expect(snapshots.at(-1)).not.toBe(initialActions);
    fireEvent.press(screen.getByRole("button", { name: "Clear auth error" }));
    expect(replacement).toHaveBeenCalledTimes(1);
  });

  it("publishes current user selectors and immediately retires them on an account change", () => {
    render(<AuthStatus />);
    expect(screen.getByText("Signed out")).toBeTruthy();

    act(() => {
      useAuthStore.setState({
        user: {
          id: "account-a-user",
          email: "reader@example.com",
          username: "Reader A",
          avatar_url: null,
          role: "admin",
          is_active: true,
          created_at: "2026-09-12T00:00:00Z",
        },
      });
    });
    expect(screen.getByText("Reader A")).toBeTruthy();
    expect(screen.getByText("Authenticated")).toBeTruthy();
    expect(screen.getByText("Admin")).toBeTruthy();

    act(() => useAuthStore.getState()._bindSession("backend/account-b"));
    expect(screen.queryByText("Reader A")).toBeNull();
    expect(screen.getByText("Signed out")).toBeTruthy();
    expect(screen.getByText("Anonymous")).toBeTruthy();
    expect(screen.getByText("Not admin")).toBeTruthy();
    expect(screen.getByText("Loading session")).toBeTruthy();
  });
});
