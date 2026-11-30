// Manual export only. The app builds against the reviewed, checked-in catalog.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";

const limit = 50;
const featuredCount = 16;
const checkedInCatalog = new URL(
  "../src/features/nav/data/onboardingPodcasts.json",
  import.meta.url,
);
// The initial review verified these feeds were not English using RSS metadata.
const excludedFeeds = new Set([
  "https://feeds.acast.com/public/shows/66556d86a8e5c200126c6fac",
  "https://feeds.simplecast.com/qD8JsErd",
  "https://anchor.fm/s/fb3b6d38/podcast/rss",
]);
const credentialParam =
  /^(?:access_token|api_key|apikey|auth|authorization|credential|jwt|key_pair_id|password|policy|refresh_token|secret|sig|signature|token|x_amz_.*|x_goog_.*)$/;
const usage =
  "Usage: node apps/mobile/scripts/refresh-onboarding-podcasts.mjs --output <new-draft.json> [--api-base <dev-backend-url>] (set PODCAST_ONBOARDING_ACCESS_TOKEN)";

function publicUrl(value, apiHost, { artwork = false } = {}) {
  if (typeof value !== "string" || !URL.canParse(value)) return;
  const url = new URL(value);
  const host = url.hostname.replace(/\.$/, "");
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    host === apiHost ||
    !host.includes(".") ||
    isIP(host) ||
    /\.(?:internal|invalid|local|localdomain|localhost|test)$/.test(host) ||
    [...url.searchParams.keys()].some((key) =>
      credentialParam.test(key.toLowerCase().replaceAll("-", "_")),
    )
  ) {
    return;
  }
  // The checked-in snapshot uses only public Apple CDN artwork, never a
  // backend delivery capability. Other providers can use the placeholder.
  if (
    artwork &&
    (url.protocol !== "https:" ||
      !/^is\d+(?:-ssl)?\.mzstatic\.com$/.test(host) ||
      url.port ||
      url.search)
  ) {
    return;
  }
  url.hash = "";
  return url.href;
}

function projectShow(row, apiHost) {
  const title = typeof row?.title === "string" ? row.title.trim() : "";
  const rss = publicUrl(row?.rss_url, apiHost);
  if (!title || !rss || row.explicit === true || excludedFeeds.has(rss)) return;
  const author = typeof row.author === "string" ? row.author.trim() : "";
  const image = publicUrl(row.artwork_url, apiHost, { artwork: true });
  return {
    title,
    ...(author ? { author } : {}),
    rss_url: rss,
    ...(image ? { artwork_url: image } : {}),
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      "api-base": { type: "string", default: "http://127.0.0.1:8000" },
      output: { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  const token = process.env.PODCAST_ONBOARDING_ACCESS_TOKEN?.trim();
  if (!token || !values.output) throw new Error(usage);
  if (!URL.canParse(values["api-base"])) {
    throw new Error("--api-base must be a development backend origin");
  }
  const base = new URL(values["api-base"]);
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname);
  if (
    !(base.protocol === "https:" || (base.protocol === "http:" && loopback)) ||
    base.username ||
    base.password ||
    base.pathname !== "/" ||
    base.search ||
    base.hash
  ) {
    throw new Error("Use an HTTPS development origin (HTTP is loopback only)");
  }
  const apiHost = base.hostname.replace(/\.$/, "");
  const current = JSON.parse(await readFile(checkedInCatalog, "utf8"));
  const featured = current.all_show_indices
    .slice(0, featuredCount)
    .map((index) => projectShow(current.shows[index], apiHost));
  if (featured.length !== featuredCount || featured.some((show) => !show)) {
    throw new Error(
      "Review the featured feeds in the checked-in catalog first",
    );
  }

  async function getList(path, params) {
    const url = new URL(`/api/podcast/${path}`, base);
    if (params) url.search = new URLSearchParams(params);
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok)
      throw new Error(`${path} returned HTTP ${response.status}`);
    const rows = await response.json();
    if (!Array.isArray(rows)) throw new Error(`${path} did not return a list`);
    return rows;
  }

  const categories = await getList("categories");
  if (
    categories.length !== 22 ||
    categories.some(
      (row) =>
        typeof row?.slug !== "string" ||
        !/^[a-z][a-z0-9-]*$/.test(row.slug) ||
        row.slug === "all" ||
        typeof row.name !== "string" ||
        !row.name.trim(),
    ) ||
    new Set(categories.map(({ slug }) => slug)).size !== categories.length
  ) {
    throw new Error("Expected 22 distinct podcast categories");
  }

  async function readChart(category) {
    const rows = await getList("trending", {
      country: "US",
      limit: String(limit),
      ...(category ? { category } : {}),
    });
    const shows = new Map();
    for (const row of rows) {
      const show = projectShow(row, apiHost);
      if (show && !shows.has(show.rss_url)) shows.set(show.rss_url, show);
    }
    if (shows.size < featuredCount) {
      throw new Error(
        `Too few eligible shows in ${category ?? "All"}; review the backend charts`,
      );
    }
    return [...shows.values()].slice(0, limit);
  }

  const shows = [];
  const indexByFeed = new Map();
  const indicesFor = (rows) =>
    rows.map((row) => {
      if (!indexByFeed.has(row.rss_url)) {
        indexByFeed.set(row.rss_url, shows.length);
        shows.push(row);
      }
      return indexByFeed.get(row.rss_url);
    });
  const categoryLists = [];
  for (const { slug, name } of categories) {
    categoryLists.push({
      slug,
      name,
      show_indices: indicesFor(await readChart(slug)),
    });
  }
  const featuredFeeds = new Set(featured.map(({ rss_url }) => rss_url));
  const all = [
    ...featured,
    ...(await readChart()).filter(({ rss_url }) => !featuredFeeds.has(rss_url)),
  ].slice(0, limit);
  const draft = {
    schema_version: 1,
    storefront: "US",
    categories: categoryLists,
    all_show_indices: indicesFor(all),
    shows,
  };
  const output = resolve(values.output);
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, `${JSON.stringify(draft, null, 2)}\n`, {
    flag: "wx",
  });
  console.log(
    `Wrote ${shows.length} shows across ${categories.length} categories and All to ${output}. Review before replacing the app catalog.`,
  );
}

try {
  await main();
} catch (error) {
  console.error(`Podcast catalog refresh failed: ${error.message}`);
  process.exitCode = 1;
}
