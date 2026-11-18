import { useEffect, useLayoutEffect, useRef } from "react";
import { Platform } from "react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  getUsageAnalyticsDataExample,
  type AnalyticsInvitationOffer,
  type UsageAnalytics,
} from "@lumoralingo/shared/telemetry";
import {
  confirmNativeDialog,
  getActiveNativeDialog,
  subscribeToNativeDialogs,
} from "../components/ui/nativeDialog";
import { showNativeNotice } from "../components/ui/nativeNotice";
import { mobileAudioOwnership } from "../services/MobileAudioOwnership";
import { mobileUsageActivity } from "./invitationActivity";

/** Runs inside the ready shell; never waits on a provider or blocks navigation. */
export function AnalyticsInvitationHost() {
  const { t } = useI18n();
  const translate = useRef(t);
  useLayoutEffect(() => {
    translate.current = t;
  }, [t]);
  useEffect(() => {
    let mounted = true;
    let pending = false;
    let runtime: UsageAnalytics | null = null;
    let unsubscribeConsent = () => {};
    let active: {
      offer: AnalyticsInvitationOffer;
      controller: AbortController;
    } | null = null;
    const safe = () => {
      const state = mobileUsageActivity.stoppingPoint();
      return (
        state.bound &&
        state.visible &&
        state.naturalStop &&
        !state.learning &&
        !state.playing &&
        !state.audioBusy &&
        !mobileAudioOwnership.hasPendingStop() &&
        (state.audioRegistered || mobileAudioOwnership.getSnapshot() === null)
      );
    };
    const inspect = () => {
      if (!mounted) return;
      if (
        active &&
        (!safe() ||
          !active.offer.isCurrent() ||
          runtime?.consent.snapshot().decision !== "unset")
      ) {
        const retired = active;
        active = null;
        retired.controller.abort();
      }
      if (pending || active || !safe() || getActiveNativeDialog()) return;
      pending = true;
      void import("./usageAnalytics")
        .then(async ({ peekMobileUsageAnalytics }) => {
          if (!mounted || !safe() || getActiveNativeDialog()) return;
          const next = peekMobileUsageAnalytics();
          if (!next) return;
          if (runtime !== next) {
            unsubscribeConsent();
            runtime = next;
            unsubscribeConsent = next.consent.subscribe(inspect);
          }
          const offer = next.claimInvitation({
            visible: true,
            naturalStop: true,
            playing: false,
          });
          if (!offer) return;
          const controller = new AbortController();
          active = { offer, controller };
          const nativeDetails = Platform.OS === "ios";
          const recipient = translate.current(
            "settings:usageAnalytics.recipient",
            {
              recipient: offer.recipient,
              origin: offer.captureOrigin,
            },
          );
          const allowed = await confirmNativeDialog({
            title: translate.current("settings:usageAnalytics.invitationTitle"),
            message: [
              translate.current("settings:usageAnalytics.invitationBody"),
              translate.current("settings:usageAnalytics.invitationPrivacy"),
              ...(nativeDetails
                ? [
                    translate.current(
                      "settings:usageAnalytics.invitationSettings",
                    ),
                  ]
                : [
                    recipient,
                    `${translate.current("settings:usageAnalytics.privacyNotice")}: ${offer.privacyNotice}`,
                  ]),
            ].join("\n\n"),
            confirmLabel: translate.current(
              nativeDetails
                ? "settings:usageAnalytics.allowShort"
                : "settings:usageAnalytics.allow",
            ),
            cancelLabel: translate.current(
              nativeDetails
                ? "settings:usageAnalytics.declineShort"
                : "settings:usageAnalytics.decline",
            ),
            iosDetails: nativeDetails
              ? {
                  actionLabel: translate.current(
                    "settings:usageAnalytics.dataAction",
                  ),
                  title: translate.current("settings:usageAnalytics.dataTitle"),
                  description: [
                    translate.current(
                      "settings:usageAnalytics.dataDescription",
                    ),
                    recipient,
                    `${translate.current("settings:usageAnalytics.privacyNotice")}: ${offer.privacyNotice}`,
                  ].join("\n\n"),
                  contentLabel: translate.current(
                    "settings:usageAnalytics.dataLabel",
                  ),
                  content: JSON.stringify(
                    getUsageAnalyticsDataExample(),
                    null,
                    2,
                  ),
                  closeLabel: translate.current(
                    "settings:usageAnalytics.dataDone",
                  ),
                }
              : undefined,
            dedupeKey: "usage-analytics-invitation",
            signal: controller.signal,
          });
          active = null;
          if (
            !mounted ||
            controller.signal.aborted ||
            !safe() ||
            !offer.isCurrent()
          )
            return;
          const saved = await offer.choose(allowed ? "granted" : "denied");
          if (!saved && mounted && offer.isCurrent()) {
            showNativeNotice({
              message: translate.current(
                next.consent.snapshot().error === "storage"
                  ? "settings:usageAnalytics.storageError"
                  : "settings:usageAnalytics.sdkError",
              ),
              tone: "warning",
            });
          }
        })
        .catch(() => {
          // A missing optional runtime leaves collection off and the app usable.
        })
        .finally(() => {
          pending = false;
        });
    };
    const unsubscribeActivity = mobileUsageActivity.subscribe(inspect);
    const unsubscribeDialogs = subscribeToNativeDialogs(inspect);
    const unsubscribeAudio = mobileAudioOwnership.subscribe(inspect);
    inspect();
    return () => {
      mounted = false;
      active?.controller.abort();
      active = null;
      unsubscribeActivity();
      unsubscribeDialogs();
      unsubscribeAudio();
      unsubscribeConsent();
    };
  }, []);
  return null;
}
