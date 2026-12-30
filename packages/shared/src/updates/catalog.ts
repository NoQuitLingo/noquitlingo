import { fromByteArray, toByteArray } from "base64-js";
import { UPDATE_PUBLIC_KEY } from "./releaseKey";
import type {
  UpdateCheckRequest,
  UpdateCheckResponse,
  UpdateContext,
  UpdateManifest,
  UpdateOffer,
  UpdateState,
} from "./types";

const RELEASE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-beta\.([1-9]\d*))?$/;
// The API-only hosted deployment uses vX.Y.Z-native.N release names.
const SERVER =
  /^v?((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:alpha|beta|native|rc)\.(?:0|[1-9]\d*))?)(?:\+[\w.-]+)?$/;

export function isRelease(value: unknown): value is string {
  return typeof value === "string" && value.length <= 80 && RELEASE.test(value);
}

/** Never forward arbitrary strings (including a server's private build label). */
export function sanitizeContext(context: UpdateContext): UpdateContext {
  const local = context.deployment === "local";
  const server = context.backend_version;
  return {
    deployment: local
      ? "local"
      : context.deployment === "hosted"
        ? "hosted"
        : "self_hosted",
    backend_version:
      !local && typeof server === "string" && server.length <= 96
        ? (SERVER.exec(server)?.[1] ?? null)
        : null,
    minimum_client_version:
      !local && isRelease(context.minimum_client_version)
        ? context.minimum_client_version
        : null,
  };
}

// Numeric identifiers compare by length first, avoiding precision loss on large builds.
export function compareVersion(left: string, right: string) {
  const [a, b] = [left, right].map((v) => v.split(/[.-]/));
  for (const i of [0, 1, 2, 3, 4]) {
    if (a[i] === b[i]) continue;
    if (i === 3) {
      if (!a[i] || !b[i]) return a[i] ? -1 : 1;
      return a[i] < b[i] ? -1 : 1;
    }
    return a[i].length - b[i].length || (a[i] < b[i] ? -1 : 1);
  }
  return 0;
}

export function compatibility(
  input: UpdateCheckRequest,
): UpdateState["compatibility"] {
  if (input.deployment === "local") return "compatible";
  if (!input.backend_version) return "unknown";
  if (
    input.minimum_server_version &&
    compareVersion(input.backend_version, input.minimum_server_version) < 0
  ) {
    return "server_too_old";
  }
  if (
    input.minimum_client_version &&
    compareVersion(input.installed_version, input.minimum_client_version) < 0
  ) {
    return "client_too_old";
  }
  return "compatible";
}

function invalid(): never {
  throw new Error("Untrusted update metadata");
}

function validateOffer(input: UpdateCheckRequest, offer: UpdateOffer) {
  const android = input.platform === "android";
  const preview = offer.channel === "preview";
  if (
    !isRelease(offer.version) ||
    compareVersion(offer.version, input.installed_version) <= 0 ||
    (offer.channel !== "stable" && !preview) ||
    preview !== offer.version.includes("-beta.") ||
    (preview && input.channel !== "preview") ||
    (android
      ? !Number.isSafeInteger(offer.build) ||
        !offer.build ||
        !input.installed_build ||
        offer.build > 2_100_000_000 ||
        offer.build <= input.installed_build
      : offer.build !== null) ||
    (input.minimum_client_version &&
      compareVersion(offer.version, input.minimum_client_version) < 0) ||
    (offer.minimum_server_version !== null &&
      (!isRelease(offer.minimum_server_version) ||
        (input.deployment !== "local" &&
          (!input.backend_version ||
            compareVersion(
              input.backend_version,
              offer.minimum_server_version,
            ) < 0))))
  )
    invalid();

  const name = {
    windows: `noquitlingo-desktop-${offer.version}-win-x64.exe`,
    macos: `noquitlingo-desktop-${offer.version}-mac-arm64.zip`,
    linux: `noquitlingo-desktop-${offer.version}-linux-amd64.deb`,
    android: `noquitlingo-android-v${offer.version}-${offer.build}-${input.arch}.apk`,
  }[input.platform];
  const expected = android
    ? [`${name}.sha256`]
    : input.platform === "windows"
      ? ["latest.yml", `${name}.blockmap`]
      : [];
  if (
    offer.installer.name !== name ||
    !Array.isArray(offer.assets) ||
    offer.assets.length !== expected.length ||
    !expected.every((n) => offer.assets.some((asset) => asset.name === n))
  )
    invalid();

  const tag = `${android ? "mobile" : "desktop"}-v${offer.version}`;
  const folder = `${input.platform}/${input.arch}/${offer.channel}/${offer.version}`;
  const mirror = `https://github.com/NoQuitLingo/noquitlingo/releases/download/${tag}/`;
  for (const file of [offer.installer, ...offer.assets]) {
    if (
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(file.name) ||
      file.url !== `https://downloads.noquitlingo.com/${folder}/${file.name}` ||
      file.fallback_url !== mirror + file.name ||
      !Number.isSafeInteger(file.size) ||
      file.size <= 0 ||
      file.size > 2147483647 ||
      typeof file.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(file.sha256) ||
      typeof file.sha512 !== "string" ||
      !/^[A-Za-z0-9+/]{86}==$/.test(file.sha512)
    )
      invalid();
  }
}

function validHighlights(value: UpdateManifest["highlights"]) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length <= 32 &&
    Object.entries(value).every(
      ([locale, lines]) =>
        locale.length <= 24 &&
        /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(locale) &&
        Array.isArray(lines) &&
        lines.length <= 20 &&
        lines.every(
          (line) =>
            typeof line === "string" &&
            line.length > 0 &&
            line.length <= 2000 &&
            [...line].length <= 1000,
        ),
    )
  );
}

type File = UpdateManifest["installer"];

function sameFile(a: File, b: File) {
  return (
    a.name === b.name &&
    a.size === b.size &&
    a.sha256 === b.sha256 &&
    a.sha512 === b.sha512
  );
}

// validateOffer has already required distinct, platform-specific names and
// pinned both URLs. The signed inventory contains metadata, not locations.
export function sameRelease(
  expected: UpdateManifest | UpdateOffer,
  offer: UpdateOffer,
) {
  return (
    expected.version === offer.version &&
    expected.channel === offer.channel &&
    expected.build === offer.build &&
    expected.minimum_server_version === offer.minimum_server_version &&
    sameFile(expected.installer, offer.installer) &&
    Array.isArray(expected.assets) &&
    expected.assets.length === offer.assets.length &&
    offer.assets.every((file) =>
      expected.assets.some((asset) => sameFile(asset, file)),
    )
  );
}

function decodeBase64(value: string, size: number) {
  if (typeof value !== "string" || value.length !== Math.ceil(size / 3) * 4)
    invalid();
  const bytes = toByteArray(value);
  // base64-js also decodes URL-safe input. Require canonical padded base64.
  if (bytes.length !== size || fromByteArray(bytes) !== value) invalid();
  return bytes;
}

async function verifyProof(
  input: UpdateCheckRequest,
  offer: UpdateOffer,
  proof: UpdateCheckResponse["proof"],
) {
  if (
    !proof ||
    Object.keys(proof).length !== 2 ||
    typeof proof.payload !== "string"
  )
    invalid();
  // Keep the verifier off startup paths, including builds that never check.
  const { ed25519 } = await import("@noble/curves/ed25519.js");
  if (
    !ed25519.verify(
      decodeBase64(proof.signature, 64),
      new TextEncoder().encode(proof.payload),
      decodeBase64(UPDATE_PUBLIC_KEY, 32),
      { zip215: false },
    )
  )
    invalid();

  // Parse only after verifying the original bytes, never a reserialized object.
  const release: {
    schema: string;
    revision: number;
    expires_at: number;
    manifest: UpdateManifest;
  } = JSON.parse(proof.payload);
  const { manifest, revision, expires_at } = release;
  if (
    Object.keys(release).length !== 4 ||
    release.schema !== "noquitlingo.release.v1" ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    !Number.isSafeInteger(expires_at) ||
    expires_at <= Date.now() / 1000 ||
    Object.keys(manifest).length !== 11 ||
    manifest.platform !== input.platform ||
    manifest.arch !== input.arch ||
    manifest.distribution !== input.distribution ||
    typeof manifest.commit !== "string" ||
    !/^[0-9a-f]{40}$/.test(manifest.commit) ||
    !validHighlights(manifest.highlights) ||
    !sameRelease(manifest, offer) ||
    [manifest.installer, ...manifest.assets].some(
      (file) => Object.keys(file).length !== 4,
    )
  )
    invalid();
  // Only the signed release can supply UI copy. The catalog's notes may be
  // missing, altered or contain older versions without independent proofs.
  const { version, highlights } = manifest;
  const notes = Object.keys(highlights).length ? [{ version, highlights }] : [];
  return { revision, expiresAt: expires_at, notes };
}

export async function validateDecision(
  input: UpdateCheckRequest,
  result: UpdateCheckResponse,
) {
  if (
    !isRelease(input.installed_version) ||
    result.channel !== input.channel ||
    !Array.isArray(result.enabled_channels) ||
    !result.enabled_channels.includes(result.channel) ||
    !result.enabled_channels.every(
      (ch) => ch === "stable" || ch === "preview",
    ) ||
    ![
      "available",
      "up_to_date",
      "client_too_old",
      "server_too_old",
      "unknown",
    ].includes(result.status) ||
    (result.status === "available") !== !!result.recommended ||
    typeof result.mandatory !== "boolean" ||
    (result.mandatory &&
      (!result.recommended ||
        !input.backend_version ||
        !input.minimum_client_version ||
        compareVersion(input.installed_version, input.minimum_client_version) >=
          0)) ||
    (result.latest_version !== null && !isRelease(result.latest_version)) ||
    (result.latest_version === null &&
      (result.recommended !== null ||
        result.latest_minimum_server_version !== null)) ||
    (input.platform !== "android" &&
      result.latest_version !== null &&
      ((input.channel !== "preview" &&
        result.latest_version.includes("-beta.")) ||
        (result.status === "up_to_date" &&
          compareVersion(result.latest_version, input.installed_version) >
            0))) ||
    (result.latest_minimum_server_version !== null &&
      !isRelease(result.latest_minimum_server_version)) ||
    !Array.isArray(result.notes)
  )
    invalid();
  if (result.recommended === null) {
    if (result.proof !== null) invalid();
    return null;
  }
  validateOffer(input, result.recommended);
  if (
    input.platform !== "android" &&
    (!result.latest_version ||
      compareVersion(result.latest_version, result.recommended.version) < 0)
  )
    invalid();
  return verifyProof(input, result.recommended, result.proof);
}
