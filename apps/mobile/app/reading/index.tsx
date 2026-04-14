import { Redirect } from "expo-router";

export default function ReadingIndexRoute() {
  return <Redirect href="/(tabs)/sources?tab=library" />;
}
