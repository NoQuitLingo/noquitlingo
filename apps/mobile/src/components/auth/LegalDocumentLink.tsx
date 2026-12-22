import { Linking, Text } from "react-native";
import { LEGAL_DOCUMENTS, type LegalDocument } from "@noquitlingo/api";
import { message } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { showNativeNotice } from "../ui/nativeNotice";

export function LegalDocumentLink({
  document,
  emphasized = false,
}: {
  document: LegalDocument;
  emphasized?: boolean;
}) {
  const { t } = useI18n();
  return (
    <Text
      accessibilityRole="link"
      className={
        emphasized
          ? "font-medium text-text-primary underline"
          : "text-text-secondary underline"
      }
      onPress={() => {
        void Linking.openURL(LEGAL_DOCUMENTS[document]).catch(() =>
          showNativeNotice({
            message: message("auth:legal.openFailed"),
            tone: "warning",
            dedupeKey: "legal-document-link",
          }),
        );
      }}
    >
      {t(
        document === "terms"
          ? "settings:about.termsOfUse"
          : "settings:about.privacyPolicy",
      )}
    </Text>
  );
}
