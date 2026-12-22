// The notice and account-creation payload must refer to the same Terms.
export const SIGNUP_TERMS_VERSION = "1.0";
export const LEGAL_DOCUMENTS = {
  terms: "https://noquitlingo.com/terms",
  privacy: "https://noquitlingo.com/privacy",
} as const;
export type LegalDocument = keyof typeof LEGAL_DOCUMENTS;
