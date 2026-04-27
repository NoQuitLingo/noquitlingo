import { Stack } from "expo-router";
import { surfaceStyles } from "../../src/styles/surfaces";

export default function PodcastLayout() {
  return (
    <Stack
      screenOptions={{
        headerShown: false,
        animation: "none",
        contentStyle: surfaceStyles.page,
      }}
    />
  );
}
