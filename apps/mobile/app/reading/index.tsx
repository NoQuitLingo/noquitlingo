import { Redirect } from "expo-router";
import { mobileRoutes } from "../../src/navigation/routes";

export default function ReadingIndexRoute() {
  return <Redirect href={mobileRoutes.tabSources({ tab: "library" }) as never} />;
}
