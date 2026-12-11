const REPOSITORY = "lumoralingo/lumoralingo";
const RELEASES_API = `https://api.github.com/repos/${REPOSITORY}/releases`;
const VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const TAG_PREFIX = "desktop-v";
const MAX_RELEASE_PAGES = 3;

interface WindowsDesktopRelease {
  version: string;
  url: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isNewerVersion(candidate: string, current: string): boolean {
  const parts = current.split(".");
  for (const [index, part] of candidate.split(".").entries()) {
    const other = parts[index];
    if (part !== other) {
      return part.length === other.length
        ? part > other
        : part.length > other.length;
    }
  }
  return false;
}

export async function findWindowsDesktopUpdate(
  request: (url: string, options: RequestInit) => Promise<Response>,
  currentVersion: string,
  arch: string,
): Promise<WindowsDesktopRelease | null> {
  if (!VERSION.test(currentVersion)) {
    throw new Error("Unsupported desktop version");
  }

  let newest: WindowsDesktopRelease | null = null;
  const options: RequestInit = {
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2026-03-10",
    },
  };

  for (let page = 1; page <= MAX_RELEASE_PAGES; page++) {
    const response = await request(
      `${RELEASES_API}?per_page=100&page=${page}`,
      options,
    );
    if (!response.ok) {
      throw new Error(`GitHub release check failed: ${response.status}`);
    }
    const releases: unknown = await response.json();
    if (!Array.isArray(releases)) {
      throw new Error("Invalid GitHub release list");
    }
    for (const release of releases as unknown[]) {
      if (
        !isRecord(release) ||
        release.draft !== false ||
        release.prerelease !== false ||
        typeof release.tag_name !== "string" ||
        !release.tag_name.startsWith(TAG_PREFIX) ||
        !Array.isArray(release.assets)
      ) {
        continue;
      }
      const tag = release.tag_name;
      const version = tag.slice(TAG_PREFIX.length);
      if (
        !VERSION.test(version) ||
        !isNewerVersion(version, newest?.version ?? currentVersion)
      ) {
        continue;
      }
      const installer = `lumoralingo-desktop-${version}-win-${arch}.exe`;
      if (
        release.assets.some(
          (asset: unknown) =>
            isRecord(asset) &&
            asset.state === "uploaded" &&
            asset.name === installer,
        )
      ) {
        newest = {
          version,
          url: `https://github.com/${REPOSITORY}/releases/tag/${tag}`,
        };
      }
    }
    if (!response.headers.get("link")?.includes('rel="next"')) {
      return newest;
    }
  }
  throw new Error("GitHub release list exceeded the check limit");
}
