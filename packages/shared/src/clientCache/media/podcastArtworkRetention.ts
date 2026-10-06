/** Direct trusted backend artwork. Discovery tokens, third-party URLs and
 * redirects are not an alternate authority for this exact feed/episode key. */
export function podcastArtworkRetentionKey(
  uri: string,
  backend: string,
): string | undefined {
  try {
    const base = new URL(backend),
      url = new URL(uri, base);
    if (url.origin !== base.origin || url.username || url.password || url.hash)
      return undefined;
    const prefix = base.pathname.replace(/\/+$/, "");
    if (!url.pathname.startsWith(`${prefix}/`)) return undefined;
    const match =
      /^\/api\/podcast\/(feed|episode)\/([1-9][0-9]*)\/artwork$/.exec(
        url.pathname.slice(prefix.length),
      );
    const variant = url.searchParams.get("variant") ?? "thumb";
    if (!match || !["thumb", "large"].includes(variant)) return undefined;
    for (const key of url.searchParams.keys())
      if (
        ![
          "variant",
          "access_token",
          "token",
          "local_profile",
          "local_profile_id",
          "_auth",
        ].includes(key)
      )
        return undefined;
    return `podcast-artwork/${match[1]}/${match[2]}/${variant}`;
  } catch {
    return undefined;
  }
}
