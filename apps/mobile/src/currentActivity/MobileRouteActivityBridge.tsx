import { useMemo } from "react";
import { usePathname } from "expo-router";
import {
  useActivitySource,
  type ActivityContributionV1,
} from "@noquitlingo/shared/current-activity";

const SOURCE_ID = "mobile:route";

function routeIdentity(pathname: string) {
  if (pathname.startsWith("/settings")) {
    return { domain: "settings", activity: "configuring_settings" };
  }
  if (pathname.startsWith("/performance") || pathname.includes("stats")) {
    return { domain: "insights", activity: "viewing_insights" };
  }
  if (pathname.startsWith("/account") || pathname.startsWith("/login")) {
    return { domain: "account", activity: "managing_account" };
  }
  if (pathname.startsWith("/podcast")) {
    return { domain: "podcast", activity: "browsing_podcasts" };
  }
  if (pathname.startsWith("/review")) {
    return { domain: "review", activity: "browsing_review" };
  }
  if (
    pathname.startsWith("/library") ||
    pathname.startsWith("/reading") ||
    pathname.startsWith("/comic") ||
    pathname.startsWith("/audiobook")
  ) {
    return { domain: "library", activity: "browsing_library" };
  }
  if (pathname.startsWith("/voice")) {
    return { domain: "voice", activity: "preparing_voice_practice" };
  }
  if (pathname.startsWith("/study") || pathname.startsWith("/sentence-study")) {
    return {
      domain: "sentence_study",
      activity: "browsing_sentence_study",
    };
  }
  return { domain: "navigation", activity: "navigating" };
}

export function MobileRouteActivityBridge() {
  const pathname = usePathname() || "/";
  const contribution = useMemo<ActivityContributionV1>(() => {
    const identity = routeIdentity(pathname);
    return {
      id: SOURCE_ID,
      platform: "mobile",
      domain: identity.domain,
      activity: identity.activity,
      priority: 10,
      updatedAt: new Date().toISOString(),
      resource: {
        type: "route",
        id: pathname,
      },
      state: {
        type: "generic",
        kind: "route",
        data: { pathname },
      },
    };
  }, [pathname]);

  useActivitySource(SOURCE_ID, {
    contribution,
    role: "primary",
    attention: "visible",
    signature: pathname,
  });

  return null;
}

export default MobileRouteActivityBridge;
