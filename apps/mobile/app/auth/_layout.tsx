import { Stack } from "expo-router";
import { surfaceStyles } from "../../src/styles/surfaces";

export default function AuthLayout() {
  return <Stack screenOptions={{ headerShown: false, contentStyle: surfaceStyles.page }} />;
}
