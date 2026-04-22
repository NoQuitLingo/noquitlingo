import { Redirect } from "expo-router";
import { mobileRoutes } from "../src/navigation/routes";

export default function Index() {
  return <Redirect href={mobileRoutes.tabHome() as never} />;
}
