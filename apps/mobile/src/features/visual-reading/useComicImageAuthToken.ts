import {
  createProtectedImageAuthTokenLoader,
  loadFreshProtectedImageAuthToken,
  useProtectedImageAuthToken,
  type ProtectedImageAuthService,
  type ProtectedImageAuthTokenLoadOptions,
} from "../../hooks/useProtectedImageAuthToken";

export type ComicImageAuthService = ProtectedImageAuthService;
export type ComicImageAuthTokenLoadOptions =
  ProtectedImageAuthTokenLoadOptions;

export const loadFreshComicImageAuthToken =
  loadFreshProtectedImageAuthToken;
export const createComicImageAuthTokenLoader =
  createProtectedImageAuthTokenLoader;

export function useComicImageAuthToken() {
  return useProtectedImageAuthToken();
}
