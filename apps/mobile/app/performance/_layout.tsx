import { Stack } from "expo-router";
import { surfaceStyles } from "../../src/styles/surfaces";

export default function PerformanceLayout() {
  return <Stack screenOptions={{ headerShown: false, contentStyle: surfaceStyles.page }} />;
}
