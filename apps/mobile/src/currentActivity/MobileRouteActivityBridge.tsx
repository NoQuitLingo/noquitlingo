import { useMemo } from "react";
import { usePathname } from "expo-router";
import {
  useActivitySource,
  type ActivityContributionV1,
} from "@lumoralingo/shared/current-activity";

const SOURCE_ID = "mobile:route";

function routeIdentity(pathname: string) {
  if (pathname.startsWith("/settings")) {
    return {
      domain: "settings",
      activity: "configuring_settings",
      title: "Settings",
    };
  }
  if (pathname.startsWith("/performance") || pathname.includes("stats")) {
    return {
      domain: "insights",
      activity: "viewing_insights",
      title: "Learning insights",
    };
  }
  if (pathname.startsWith("/account") || pathname.startsWith("/login")) {
    return {
      domain: "account",
      activity: "managing_account",
      title: "Account",
    };
  }
  if (pathname.startsWith("/podcast")) {
    return {
      domain: "podcast",
      activity: "browsing_podcasts",
      title: "Podcasts",
    };
  }
  if (pathname.startsWith("/review")) {
    return { domain: "review", activity: "browsing_review", title: "Review" };
  }
  if (
    pathname.startsWith("/sources") ||
    pathname.startsWith("/reading") ||
    pathname.startsWith("/comic") ||
    pathname.startsWith("/audiobook")
  ) {
    return {
      domain: "library",
      activity: "browsing_library",
      title: "Library",
    };
  }
  if (pathname.startsWith("/voice")) {
    return {
      domain: "voice",
      activity: "preparing_voice_practice",
      title: "Voice",
    };
  }
  if (pathname.startsWith("/study") || pathname.startsWith("/sentence-study")) {
    return {
      domain: "sentence_study",
      activity: "browsing_sentence_study",
      title: "Sentence Study",
    };
  }
  return { domain: "navigation", activity: "navigating", title: "Home" };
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
      title: identity.title,
      priority: 10,
      updatedAt: new Date().toISOString(),
      resource: {
        type: "route",
        id: pathname,
        title: identity.title,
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
