import { LEGAL_DOCUMENTS, type LegalDocument } from "@lumoralingo/api";
import { SignupLegalNoticeText, useI18n } from "@lumoralingo/i18n/react";

export function LegalDocumentLink({ document }: { document: LegalDocument }) {
  const { t } = useI18n();
  return (
    <a
      href={LEGAL_DOCUMENTS[document]}
      target="_blank"
      rel="noopener noreferrer"
      className="underline underline-offset-2 hover:text-text-primary focus-visible:outline-brand"
    >
      {t(
        document === "terms"
          ? "settings:about.termsOfUse"
          : "settings:about.privacyPolicy",
      )}
    </a>
  );
}

export function SignupLegalNotice() {
  return (
    <p className="text-sm leading-5 text-text-secondary">
      <SignupLegalNoticeText
        terms={<LegalDocumentLink document="terms" />}
        privacy={<LegalDocumentLink document="privacy" />}
      />
    </p>
  );
}
