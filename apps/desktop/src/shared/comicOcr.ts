import type { ContentOcrResponse } from "@noquitlingo/api";

export type ComicOcrPage = {
  scope: string;
  sourceId: string;
  documentRevision: string;
  pageIndex: number;
  languageHint?: string;
};
export type ComicOcrStatus = {
  installed: boolean;
  hasResults?: boolean;
  installing: boolean;
  bytes: number;
  received: number;
};
export interface ComicOcrApi {
  setOwner(scope: string | null): Promise<void>;
  status(): Promise<ComicOcrStatus>;
  install(): Promise<void>;
  cancelInstall(): Promise<void>;
  removeModel(): Promise<void>;
  clearResults(scope: string): Promise<void>;
  read(page: ComicOcrPage): Promise<ContentOcrResponse | null>;
  scan(
    page: ComicOcrPage,
    requestId: string,
    bytes: Uint8Array,
  ): Promise<ContentOcrResponse>;
  cancel(requestId: string): Promise<void>;
  subscribe(listener: (status: ComicOcrStatus) => void): () => void;
}
