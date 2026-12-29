import { LEGAL_DOCUMENTS, type LegalDocument } from "@noquitlingo/api";
import { SignupLegalNoticeText, useI18n } from "@noquitlingo/i18n/react";

export function LegalDocumentLink({ document }: { document: LegalDocument }) {
  const { t } = useI18n();
  return (
    <a
      href={LEGAL_DOCUMENTS[document]}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-block max-w-full break-words underline underline-offset-2 hover:text-text-primary focus-visible:outline-brand"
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
    <p className="px-2 text-center text-[12.25px] leading-[17.5px] text-text-secondary [&_a]:font-medium [&_a]:text-text-primary">
      <SignupLegalNoticeText
        terms={<LegalDocumentLink document="terms" />}
        privacy={<LegalDocumentLink document="privacy" />}
      />
    </p>
  );
}
