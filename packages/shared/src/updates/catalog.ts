import type {
  UpdateCheckRequest,
  UpdateCheckResponse,
  UpdateContext,
  UpdateOffer,
  UpdateState,
} from "./types";

const RELEASE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-beta\.([1-9]\d*))?$/;
// The API-only hosted deployment uses vX.Y.Z-native.N release names.
const SERVER =
  /^v?((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:alpha|beta|native|rc)\.(?:0|[1-9]\d*))?)(?:\+[\w.-]+)?$/;

function isRelease(value: unknown): value is string {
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
function compareVersion(left: string, right: string) {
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

  const name = android
    ? `lumoralingo-android-v${offer.version}-${offer.build}.apk`
    : `lumoralingo-desktop-${offer.version}-win-x64.exe`;
  const expected = android
    ? [`${name}.sha256`]
    : ["latest.yml", `${name}.blockmap`];
  if (
    offer.installer.name !== name ||
    !Array.isArray(offer.assets) ||
    offer.assets.length !== expected.length ||
    !expected.every((n) => offer.assets.some((asset) => asset.name === n))
  )
    invalid();

  const tag = `${android ? "android" : "desktop"}-v${offer.version}`;
  const folder = `${input.platform}/${input.arch}/${offer.channel}/${offer.version}`;
  const mirror = ["lumoralingo", "releases"]
    .map(
      (repo) =>
        `https://github.com/lumoralingo/${repo}/releases/download/${tag}/`,
    )
    .find((base) => offer.installer.fallback_url === base + name);
  if (!mirror) invalid();
  for (const file of [offer.installer, ...offer.assets]) {
    if (
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(file.name) ||
      file.url !== `https://downloads.lumoralingo.com/${folder}/${file.name}` ||
      file.fallback_url !== mirror + file.name ||
      !Number.isSafeInteger(file.size) ||
      file.size <= 0 ||
      file.size > 2147483647 ||
      !/^[a-f0-9]{64}$/.test(file.sha256) ||
      !/^[A-Za-z0-9+/]{86}==$/.test(file.sha512)
    )
      invalid();
  }
}

export function validateDecision(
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
    (result.latest_minimum_server_version !== null &&
      !isRelease(result.latest_minimum_server_version)) ||
    !Array.isArray(result.notes) ||
    !result.notes.every(
      (entry) =>
        isRelease(entry.version) &&
        entry.highlights &&
        Object.values(entry.highlights).every(
          (lines) =>
            Array.isArray(lines) &&
            lines.every((line) => typeof line === "string"),
        ),
    )
  )
    invalid();
  if (result.recommended) validateOffer(input, result.recommended);
}
