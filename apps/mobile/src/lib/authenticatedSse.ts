import { authService } from "@lumoralingo/api";

type SseHeaders = Record<string, string>;

export async function buildAuthenticatedSseOptions<
  T extends { headers?: SseHeaders },
>(options: T): Promise<T> {
  const accessToken = await authService.getAccessToken();
  const headers: SseHeaders = {
    ...(options.headers || {}),
  };

  if (accessToken?.trim() && !headers.Authorization) {
    headers.Authorization = `Bearer ${accessToken.trim()}`;
  }

  return {
    ...options,
    headers,
  };
}
