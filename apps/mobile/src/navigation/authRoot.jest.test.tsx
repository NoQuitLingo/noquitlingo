import React, { useEffect, useState } from "react";
import { Pressable, Text } from "react-native";
import { Stack, Tabs, router, useSegments } from "expo-router";
import {
  act,
  fireEvent,
  renderRouter,
  screen,
  waitFor,
} from "expo-router/testing-library";

import { getMobileAuthGuardRedirect } from "./authGuard";
import { useMobileAuthRedirect } from "./useMobileAuthRedirect";

function Root() {
  const [hasUser, setHasUser] = useState(true);
  const segments = useSegments();
  const redirect = useMobileAuthRedirect();
  useEffect(() => {
    const target = getMobileAuthGuardRedirect({ hasUser, segments });
    if (target) redirect(target);
  }, [hasUser, redirect, segments]);

  return (
    <>
      <Stack screenOptions={{ headerShown: false, animation: "none" }} />
      {hasUser && (
        <Pressable testID="logout" onPress={() => setHasUser(false)} />
      )}
    </>
  );
}

it("removes authenticated Back history when the root routes logout to sign-in", async () => {
  const app = renderRouter(
    {
      _layout: Root,
      "(tabs)/_layout": () => <Tabs screenOptions={{ headerShown: false }} />,
      "(tabs)/nav": () => <Text>Home</Text>,
      "settings/_layout": () => (
        <Stack screenOptions={{ headerShown: false }} />
      ),
      "settings/index": () => <Text>Settings</Text>,
      "settings/account": () => <Text>Account</Text>,
      "settings/change-password": () => <Text>Change password</Text>,
      "auth/_layout": () => <Stack screenOptions={{ headerShown: false }} />,
      "auth/login": () => <Text>Sign in</Text>,
    },
    { initialUrl: "/nav" },
  );

  act(() => router.push("/settings"));
  await waitFor(() => expect(app.getPathname()).toBe("/settings"));
  act(() => router.push("/settings/account"));
  await waitFor(() => expect(app.getPathname()).toBe("/settings/account"));
  act(() => router.push("/settings/change-password"));
  await waitFor(() =>
    expect(app.getPathname()).toBe("/settings/change-password"),
  );
  expect(router.canGoBack()).toBe(true);
  act(() => router.back());
  await waitFor(() => expect(app.getPathname()).toBe("/settings/account"));

  fireEvent.press(screen.getByTestId("logout"));
  await waitFor(() => expect(app.getPathname()).toBe("/auth/login"));
  expect(screen.getByText("Sign in")).toBeTruthy();
  expect(router.canGoBack()).toBe(false);
});
