import { apiGet } from "./auth";

export const getContentPlayerBundle = async (
  sourceType: string,
  contentId: string,
  params?: URLSearchParams,
  options?: RequestInit,
) => {
  const query = params?.toString() ? `?${params.toString()}` : "";
  return apiGet(
    `/api/content/player/${sourceType}/${contentId}${query}`,
    options,
  );
};
