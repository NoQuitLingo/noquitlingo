import type {
  DictionaryLink,
  DictionaryPresentationSession,
  PreparedDictionaryDocument,
  ResolvedDictionaryTheme,
} from "./policy";
export type DictionaryPresentationRequest =
  | {
      operation: "presentation-begin";
      installationId: string;
      revision: string;
      documentId: string;
      requestId: string;
    }
  | {
      operation: "presentation-stylesheet";
      presentationId: string;
      capability: string;
      path: string;
      requestId: string;
    }
  | {
      operation: "presentation-publish";
      presentationId: string;
      capability: string;
      prepared: PreparedDictionaryDocument;
      theme: ResolvedDictionaryTheme;
      requestId: string;
    }
  | {
      operation: "presentation-theme";
      presentationId: string;
      capability: string;
      theme: ResolvedDictionaryTheme;
    }
  | {
      operation: "presentation-action";
      presentationId: string;
      capability: string;
      linkId: string;
    }
  | {
      operation: "presentation-close";
      presentationId: string;
      capability: string;
    };
export type DictionaryPresentationData =
  | DictionaryPresentationSession
  | { url: string }
  | { stylesheet?: string }
  | { css: string; preserveColors: boolean }
  | { link: DictionaryLink; audioUrl?: string };
