import { Text } from "react-native";
import { SignupLegalNoticeText } from "@lumoralingo/i18n/react";
import { LegalDocumentLink } from "../../components/auth/LegalDocumentLink";

export function SignupLegalNotice() {
  return (
    <Text
      accessible={false}
      className="px-2 text-center text-sm leading-5 text-text-secondary"
    >
      <SignupLegalNoticeText
        terms={<LegalDocumentLink document="terms" emphasized />}
        privacy={<LegalDocumentLink document="privacy" emphasized />}
      />
    </Text>
  );
}
