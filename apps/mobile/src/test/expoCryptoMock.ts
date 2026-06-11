export const CryptoDigestAlgorithm = {
  MD2: "MD2",
  MD5: "MD5",
  SHA1: "SHA-1",
  SHA256: "SHA-256",
  SHA384: "SHA-384",
  SHA512: "SHA-512",
};

export function randomUUID() {
  return "00000000-0000-4000-8000-000000000000";
}

export function getRandomBytes(byteCount: number) {
  return new Uint8Array(Math.max(0, byteCount));
}

export async function digestStringAsync(_algorithm: string, value: string) {
  return value;
}
