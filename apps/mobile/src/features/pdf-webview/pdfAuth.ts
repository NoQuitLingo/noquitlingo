type PdfAuthTokenService = {
  getAccessToken(): Promise<string | null>;
  isTokenExpired(): Promise<boolean>;
  refreshAccessToken(): Promise<unknown>;
};

export async function loadFreshPdfAccessToken(
  auth: PdfAuthTokenService,
  forceRefresh = false,
): Promise<string | null> {
  let existingToken: string | null = null;
  let existingTokenExpired = true;
  try {
    existingToken = await auth.getAccessToken();
    existingTokenExpired = existingToken ? await auth.isTokenExpired() : true;
  } catch {
    existingToken = null;
    existingTokenExpired = true;
  }
  if (!forceRefresh && existingToken && !existingTokenExpired) {
    return existingToken;
  }

  try {
    await auth.refreshAccessToken();
    return await auth.getAccessToken();
  } catch {
    return existingToken && !existingTokenExpired ? existingToken : null;
  }
}
