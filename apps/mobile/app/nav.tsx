import { useEffect } from "react";
import { useRouter } from "expo-router";

import { mobileRoutes } from "../src/navigation/routes";

export default function LegacyNavRoute() {
  const router = useRouter();

  useEffect(() => {
    router.dismissTo(mobileRoutes.tabHome() as never);
  }, [router]);

  return null;
}
