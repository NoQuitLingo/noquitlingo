import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  getUsageAnalyticsDataExample,
  type AnalyticsInvitationOffer,
  type UsageAnalytics,
} from "@noquitlingo/shared/telemetry";
import { Dialog, DialogButton } from "../components/ui/Dialog";
import { useToast } from "../components/ui/Toast";
import { webAudioOwnership } from "../services/WebAudioOwnership";
import { isDesktopRuntime } from "../utils/desktopBridge";
import { webUsageActivity } from "./invitationActivity";

type Prompt = {
  offer: AnalyticsInvitationOffer;
  close(): void;
  choose(decision: "granted" | "denied"): void;
};

/** A page-local popup; the Web Lock is held until it closes, across all tabs. */
export function AnalyticsInvitationHost() {
  const { t } = useI18n();
  const { addToast } = useToast();
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const reportFailure = useRef((_error: "storage" | "sdk") => {});
  useLayoutEffect(() => {
    reportFailure.current = (error) =>
      addToast(
        t(
          error === "storage"
            ? "settings:usageAnalytics.storageError"
            : "settings:usageAnalytics.sdkError",
        ),
        "error",
      );
  }, [addToast, t]);

  useEffect(() => {
    let mounted = true;
    let pending = false;
    let active: Prompt | null = null;
    let runtime: UsageAnalytics | null = null;
    let unsubscribeConsent = () => {};
    const safe = () => {
      const state = webUsageActivity.stoppingPoint();
      return (
        state.bound &&
        state.visible &&
        state.naturalStop &&
        !state.learning &&
        !state.playing &&
        !state.audioBusy &&
        (state.audioRegistered ||
          webAudioOwnership.getSnapshot().ownerId === null)
      );
    };
    const inspect = () => {
      if (!mounted) return;
      if (
        active &&
        (!safe() ||
          !active.offer.isCurrent() ||
          runtime?.consent.snapshot().decision !== "unset")
      )
        active.close();
      if (active || pending || !safe() || !navigator.locks) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      pending = true;
      void import("./usageAnalytics")
        .then(async ({ peekWebUsageAnalytics }) => {
          if (!mounted || !safe()) return;
          const next = peekWebUsageAnalytics();
          if (!next) return;
          if (runtime !== next) {
            unsubscribeConsent();
            runtime = next;
            unsubscribeConsent = next.consent.subscribe(inspect);
          }
          await navigator.locks.request(
            "noquitlingo:analytics:invitation:v1",
            { ifAvailable: true },
            async (lock) => {
              if (
                !lock ||
                !mounted ||
                !safe() ||
                document.querySelector('[role="dialog"][aria-modal="true"]')
              )
                return;
              const offer = next.claimInvitation({
                visible: true,
                naturalStop: true,
                playing: false,
              });
              if (!offer) return;
              await new Promise<void>((resolve) => {
                let chosen = false;
                const close = () => {
                  if (active?.offer !== offer) return;
                  active = null;
                  if (mounted) setPrompt(null);
                  resolve();
                };
                const choose = (decision: "granted" | "denied") => {
                  if (
                    chosen ||
                    active?.offer !== offer ||
                    !safe() ||
                    !offer.isCurrent()
                  ) {
                    close();
                    return;
                  }
                  chosen = true;
                  // Persistence/gate closure is synchronous; optional SDK loading must
                  // not keep this modal over the useful app while it finishes.
                  const saved = offer.choose(decision);
                  close();
                  const report = () => {
                    if (mounted && offer.isCurrent())
                      reportFailure.current(
                        next.consent.snapshot().error ?? "sdk",
                      );
                  };
                  void saved
                    .then((ok) => {
                      if (!ok) report();
                    })
                    .catch(report);
                };
                active = { offer, close, choose };
                setPrompt(active);
              });
            },
          );
        })
        .catch(() => {
          // An unavailable lock/runtime means no automatic invitation. Settings remains.
        })
        .finally(() => {
          pending = false;
        });
    };
    const unsubscribeActivity = webUsageActivity.subscribe(inspect);
    const unsubscribeAudio = webAudioOwnership.subscribe(inspect);
    inspect();
    return () => {
      mounted = false;
      active?.close();
      unsubscribeActivity();
      unsubscribeAudio();
      unsubscribeConsent();
    };
  }, []);

  if (!prompt) return null;
  return (
    <Dialog
      isOpen
      onClose={prompt.close}
      title={t("settings:usageAnalytics.invitationTitle")}
      footer={
        <>
          <DialogButton
            variant="secondary"
            onClick={() => prompt.choose("denied")}
          >
            {t("settings:usageAnalytics.decline")}
          </DialogButton>
          <DialogButton onClick={() => prompt.choose("granted")}>
            {t("settings:usageAnalytics.allow")}
          </DialogButton>
        </>
      }
    >
      <div className="space-y-3">
        <p>{t("settings:usageAnalytics.invitationBody")}</p>
        <p>{t("settings:usageAnalytics.invitationPrivacy")}</p>
        <details className="rounded-lg border border-border-subtle p-3 text-sm">
          <summary className="cursor-pointer font-semibold text-action-primary-bg">
            {t("settings:usageAnalytics.dataAction")}
          </summary>
          <h3 className="mt-3 font-semibold">
            {t("settings:usageAnalytics.dataTitle")}
          </h3>
          <p>{t("settings:usageAnalytics.dataDescription")}</p>
          <pre
            aria-label={t("settings:usageAnalytics.dataLabel")}
            tabIndex={0}
            className="mt-2 max-h-44 overflow-auto rounded-md bg-surface-raised p-2 text-xs"
          >
            {JSON.stringify(
              getUsageAnalyticsDataExample(
                isDesktopRuntime() ? "desktop" : "web",
              ),
              null,
              2,
            )}
          </pre>
        </details>
        <p>
          {t("settings:usageAnalytics.recipient", {
            recipient: prompt.offer.recipient,
            origin: prompt.offer.captureOrigin,
          })}
        </p>
        <a
          href={prompt.offer.privacyNotice}
          target="_blank"
          rel="noopener noreferrer"
          className="text-action-primary-bg underline"
        >
          {t("settings:usageAnalytics.privacyNotice")}
        </a>
      </div>
    </Dialog>
  );
}
