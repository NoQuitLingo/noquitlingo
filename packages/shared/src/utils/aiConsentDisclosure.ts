import type { AiConsentChoice } from "@lumoralingo/api";
import type { I18nRuntime } from "@lumoralingo/i18n";

export function formatAiConsentDisclosure(
  choice: AiConsentChoice,
  { t, formatter }: Pick<I18nRuntime, "t" | "formatter">,
): string {
  const recipients = formatter.formatList(choice.recipients);
  if (choice.feature === "live_cc" && choice.alignment_recipients?.length) {
    const alignmentRecipients = formatter.formatList(
      choice.alignment_recipients,
    );
    if (recipients === alignmentRecipients) {
      return t("settings:aiConsent.live_cc.subtitleSharedRecipientDisclosure", {
        recipients,
      });
    }
    return t("settings:aiConsent.live_cc.subtitleDisclosure", {
      captionRecipients: recipients,
      alignmentRecipients,
    });
  }
  return t(`settings:aiConsent.${choice.feature}.disclosure`, { recipients });
}
