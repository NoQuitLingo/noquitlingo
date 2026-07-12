import {
  userSettingsApi,
  type WordbookActiveEntriesResponse,
  type WordbookImportResponse,
  type WordbookListResponse,
  type WordbookSummary,
} from "@lumoralingo/api";

export type {
  WordbookActiveEntriesResponse,
  WordbookImportResponse,
  WordbookListResponse,
  WordbookSummary,
};

export const getWordbooks = userSettingsApi.getWordbooks;

export const importWordbook = (file: File) =>
  userSettingsApi.importWordbook(file, file.name);

export const setWordbookActive = (bookId: number, isActive: boolean) =>
  userSettingsApi.setWordbookActive(bookId, isActive);

export const deleteWordbook = userSettingsApi.deleteWordbook;

export const getActiveWordbookEntries = userSettingsApi.getActiveWordbookEntries;
