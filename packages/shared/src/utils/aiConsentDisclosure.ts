import type { AiConsentChoice } from "@noquitlingo/api";
import type { AiConsentPrompt } from "../hooks/useAiPermissions";
import type { I18nRuntime } from "@noquitlingo/i18n";

export function needsAiConsentReview({ attention }: AiConsentChoice) {
  return (
    attention === "review" ||
    attention === "alignment_added" ||
    attention === "alignment_changed"
  );
}

export function formatAiConsentDisclosure(
  choice: AiConsentChoice,
  i18n: Pick<I18nRuntime, "t" | "formatter">,
): string {
  const recipients = i18n.formatter.formatList(choice.recipients);
  if (choice.feature === "live_cc" && choice.alignment_recipients?.length) {
    const alignmentRecipients = i18n.formatter.formatList(
      choice.alignment_recipients,
    );
    if (recipients === alignmentRecipients) {
      return i18n.t(
        "settings:aiConsent.live_cc.subtitleSharedRecipientDisclosure",
        {
          recipients,
        },
      );
    }
    return i18n.t("settings:aiConsent.live_cc.subtitleDisclosure", {
      captionRecipients: recipients,
      alignmentRecipients,
    });
  }
  return i18n.t(`settings:aiConsent.${choice.feature}.disclosure`, {
    recipients,
  });
}

export function aiConsentPromptCopy(
  { choice, kind }: AiConsentPrompt,
  i18n: Pick<I18nRuntime, "t" | "formatter">,
) {
  const { feature, attention, previous_recipients } = choice;
  const title = i18n.t(`settings:aiConsent.${feature}.title`);
  if (kind === "withdrawn")
    return {
      title: i18n.t("settings:aiConsent.off", { title }),
      message: i18n.t("settings:aiConsent.offBody"),
      confirmLabel: i18n.t("common:actions.openSettings"),
      cancelLabel: i18n.t("common:actions.cancel"),
    };
  if (kind === "retry")
    return {
      title: i18n.t("settings:aiConsent.saveTitle"),
      message: i18n.t("settings:aiConsent.retryBody"),
      confirmLabel: i18n.t("common:actions.retry"),
      cancelLabel: i18n.t("common:actions.notNow"),
    };
  const full = formatAiConsentDisclosure(choice, i18n);
  const recipients = i18n.formatter.formatList(choice.recipients);
  const short =
    feature === "phrase" || feature === "library"
      ? i18n.t(`settings:aiConsent.${feature}Short`, { recipients })
      : full;
  const previous = previous_recipients?.length
    ? i18n.t("settings:aiConsent.previous", {
        recipients: i18n.formatter.formatList(previous_recipients),
      })
    : null;
  const message = [
    attention === "alignment_added" &&
      i18n.t("settings:aiConsent.alignmentAdded"),
    short,
    previous,
  ]
    .filter(Boolean)
    .join("\n\n");
  const details = [
    short !== full && full,
    feature === "dictation" && i18n.t("settings:aiConsent.microphone"),
    feature === "live_cc" &&
      choice.alignment_recipients?.length &&
      i18n.t("settings:aiConsent.subtitleHelp"),
    i18n.t("settings:aiConsent.withdrawHelp"),
  ]
    .filter(Boolean)
    .join("\n\n");
  return {
    title: i18n.t(
      needsAiConsentReview(choice)
        ? "settings:aiConsent.review"
        : "settings:aiConsent.ask",
      { title },
    ),
    message,
    confirmLabel: i18n.t(
      kind === "settings"
        ? "settings:aiConsent.allow"
        : "settings:aiConsent.allowContinue",
    ),
    cancelLabel: i18n.t("common:actions.notNow"),
    details,
  };
}
