import { Redirect } from "expo-router";

export default function AssistantLabRoute() {
  if (!__DEV__) return <Redirect href="/" />;
  const { AssistantLabScreen } = require("../src/features/voice/screens/AssistantLabScreen") as typeof import("../src/features/voice/screens/AssistantLabScreen");
  return <AssistantLabScreen />;
}
