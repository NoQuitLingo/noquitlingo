import { compareVersion, isRelease } from "@noquitlingo/shared/updates";

export function manualReleaseAsset(platform: NodeJS.Platform, arch: string) {
  if (platform === "darwin" && arch === "arm64") return "mac-arm64.dmg";
  if (platform === "linux" && arch === "x64") return "linux-amd64.deb";
  return null;
}

// The repository also publishes mobile and server releases. Desktop tags are
// deliberately not GitHub's /latest. Never use an API-provided link as a URL.
export async function checkManualRelease(installed: string, asset: string) {
  if (!isRelease(installed)) throw new Error("Invalid installed version");
  const response = await fetch(
    "https://api.github.com/repos/NoQuitLingo/noquitlingo/releases?per_page=100",
    {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "NoQuitLingo-Desktop",
      },
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(12_000),
    },
  );
  if (!response.ok) throw new Error("Release check unavailable");
  const releases = await response.json();
  if (!Array.isArray(releases)) throw new Error("Invalid release list");
  let latest: string | undefined;
  for (const release of releases) {
    if (release?.draft !== false || typeof release.tag_name !== "string")
      continue;
    const version = release.tag_name.match(/^desktop-v(.+)$/)?.[1];
    if (!isRelease(version)) continue;
    const beta = version.includes("-beta.");
    const name = `noquitlingo-desktop-${version}-${asset}`;
    if (
      release.prerelease !== beta ||
      (beta && !installed.includes("-beta.")) ||
      !Array.isArray(release.assets) ||
      !release.assets.some(
        (file: { name?: string; state?: string }) =>
          file?.name === name && file.state === "uploaded",
      )
    )
      continue;
    if (!latest || compareVersion(version, latest) > 0) latest = version;
  }
  if (!latest) throw new Error("No matching desktop release");
  return compareVersion(latest, installed) > 0 ? latest : null;
}
