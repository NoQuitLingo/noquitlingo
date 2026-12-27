import { useCallback, useMemo, useState } from "react";
import { Platform, useWindowDimensions } from "react-native";
import { usePathname, useRouter } from "expo-router";
import { authService } from "@noquitlingo/api";
import { message } from "@noquitlingo/i18n";
import { useReauthenticationEpisode } from "@noquitlingo/shared";
import { useAuthStore } from "@noquitlingo/store";
import { NativeNoticeHost } from "../../components/ui/NativeNoticeHost";
import type { NativeNoticeRequest } from "../../components/ui/nativeNotice";
import { mobileRoutes } from "../../navigation/routes";

export function ReauthenticationNoticeHost({
  bottomOffset,
}: {
  bottomOffset: number;
}) {
  const episode = useReauthenticationEpisode();
  const hasUser = useAuthStore((state) => Boolean(state.user));
  const [dismissedEpisode, setDismissedEpisode] = useState<number | null>(null);
  const pathname = usePathname();
  const { width, height } = useWindowDimensions();
  const router = useRouter();
  const dismissEpisode = useCallback(
    () => setDismissedEpisode(episode),
    [episode],
  );
  const notice = useMemo<NativeNoticeRequest | null>(() => {
    if (
      episode === null ||
      episode === dismissedEpisode ||
      !hasUser ||
      pathname !== "/nav"
    )
      return null;
    return {
      // Queue IDs are positive; recovery does not occupy or block that queue.
      id: -episode,
      tone: "info",
      placement: "top",
      durationMs: 8000,
      message: message("auth:session.expiredNotice"),
      showCloseButton: false,
      action: {
        label: message("auth:session.expiredNotice"),
        onPress: () => {
          if (authService.getReauthenticationEpisode() !== episode) return;
          router.push(mobileRoutes.authReauthenticate() as never);
        },
      },
    };
  }, [dismissedEpisode, episode, hasUser, pathname, router]);

  return (
    <NativeNoticeHost
      bottomOffset={bottomOffset}
      headerHintStart={
        Platform.OS === "ios" &&
        pathname === "/podcast/player" &&
        (width > height || width >= 440)
          ? 62
          : undefined
      }
      fallbackNotice={notice}
      onDismissFallback={dismissEpisode}
    />
  );
}
