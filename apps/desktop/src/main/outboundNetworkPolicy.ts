import { BlockList, isIP } from "node:net";

import type { DesktopNetworkSettings } from "../shared/ipc";
export type { DesktopNetworkSettings } from "../shared/ipc";

export function normalizeDesktopNetworkSettings(
  value: unknown,
): DesktopNetworkSettings {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("Invalid Desktop network settings");
  const ranges = (value as Partial<DesktopNetworkSettings>).trustedDnsCidrs;
  if (!Array.isArray(ranges))
    throw new TypeError("Trusted DNS ranges must be a CIDR array");
  const normalized = Array.from(ranges, (entry: unknown) => {
    if (typeof entry !== "string")
      throw new TypeError("Trusted DNS ranges must contain CIDR strings");
    const match = /^(198\.(?:18|19)\.\d+\.\d+)\/(\d{1,2})$/.exec(entry.trim());
    if (!match || isIP(match[1]) !== 4)
      throw new TypeError("Trusted DNS ranges must be fake-IP subnets");
    const prefix = Number(match[2]);
    if (prefix < 15 || prefix > 32 || String(prefix) !== match[2])
      throw new TypeError("Trusted DNS range prefix is invalid");
    const address = match[1]
      .split(".")
      .reduce((sum, part) => sum * 256 + Number(part), 0);
    if (address % 2 ** (32 - prefix) !== 0)
      throw new TypeError("Trusted DNS ranges must not contain host bits");
    return `${match[1]}/${prefix}`;
  });
  return { trustedDnsCidrs: [...new Set(normalized)] };
}

export function isPublicOutboundAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    const [a, b, c] = address.split(".").map(Number);
    return !(
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 168 || b === 0)) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113)
    );
  }
  if (family !== 6) return false;
  // Positive global-unicast policy excludes mapped IPv4, NAT64, ULA,
  // link-local and multicast, as well as special-use/transition ranges.
  let canonical: string;
  try {
    canonical = new URL(`http://[${address}]/`).hostname.slice(1, -1);
  } catch {
    return false;
  }
  const [first, second = "0"] = canonical.split(":");
  const prefix = Number.parseInt(first, 16);
  return (
    prefix >= 0x2000 &&
    prefix <= 0x3fff &&
    prefix !== 0x2002 &&
    prefix !== 0x3fff &&
    !(
      prefix === 0x2001 &&
      (Number.parseInt(second || "0", 16) < 0x200 || second === "db8")
    )
  );
}

/** Compile a frozen transfer policy. Invalid settings never admit a request. */
export function createOutboundDnsPolicy(settings?: DesktopNetworkSettings) {
  const { trustedDnsCidrs } = normalizeDesktopNetworkSettings(
    settings ?? { trustedDnsCidrs: [] },
  );
  const trusted = new BlockList();
  for (const cidr of trustedDnsCidrs) {
    const [address, prefix] = cidr.split("/");
    trusted.addSubnet(address, Number(prefix), "ipv4");
  }
  return {
    allowsResolvedAddress(address: string): boolean {
      return (
        isPublicOutboundAddress(address) ||
        (isIP(address) === 4 && trusted.check(address, "ipv4"))
      );
    },
  };
}
