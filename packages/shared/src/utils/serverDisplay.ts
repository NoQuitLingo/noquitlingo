const LOOPBACK_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
  "::1",
  "[::1]",
]);

export function getServerHostLabel(
  value: unknown,
  fallback = "Server",
): string {
  if (typeof value !== "string" || !value.trim()) return fallback;
  try {
    const hostname = new URL(value.trim()).hostname.trim();
    return hostname ? hostname.slice(0, 253) : fallback;
  } catch {
    return fallback;
  }
}

export function isLocalServerAddress(value: unknown): boolean {
  const hostname = getServerHostLabel(value, "").toLowerCase();
  return LOOPBACK_HOSTS.has(hostname);
}
