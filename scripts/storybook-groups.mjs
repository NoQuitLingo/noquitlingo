export function normalizeGroupPath(value) {
  return String(value ?? "")
    .trim()
    .replaceAll("\\", "/")
    .replace(/\/{2,}/g, "/")
    .replace(/^\/+|\/+$/g, "");
}

export function getStoryGroup(entry) {
  return (
    normalizeGroupPath(entry?.title) ||
    normalizeGroupPath(entry?.group) ||
    "Uncategorized"
  );
}

export function sanitizeStoryId(value) {
  const sanitized = String(value ?? "")
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/[. ]+$/g, "");
  if (!sanitized || /^\.+$/.test(sanitized)) return "story";

  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(sanitized)) {
    return `_${sanitized}`;
  }
  return sanitized;
}

function compareStable(left, right) {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function isCaptureEntry(entry, includeDocs) {
  return entry?.type === "story" || (includeDocs && entry?.type === "docs");
}

function normalizeGroups(groups) {
  return (Array.isArray(groups) ? groups : [groups])
    .map(normalizeGroupPath)
    .filter(Boolean);
}

function normalizeStoryIds(storyIds) {
  return new Set(
    (Array.isArray(storyIds) ? storyIds : [storyIds])
      .map((id) => String(id ?? "").trim())
      .filter(Boolean),
  );
}

export function matchesStoryGroup(entry, groups) {
  const selectedGroups = normalizeGroups(groups);
  if (selectedGroups.length === 0) return true;

  const group = getStoryGroup(entry);
  return selectedGroups.some(
    (selected) => group === selected || group.startsWith(`${selected}/`),
  );
}

export function filterStoryEntries(entries, options = {}) {
  const includeDocs = options.includeDocs === true;
  const storyPrefix = options.storyPrefix;
  const storyIds = normalizeStoryIds(options.storyIds);
  const sourceEntries = Array.isArray(entries) ? entries : [];
  if (storyIds.size > 0) {
    const knownIds = new Set(sourceEntries.map((entry) => entry?.id));
    const unknownIds = Array.from(storyIds).filter((id) => !knownIds.has(id));
    if (unknownIds.length > 0) {
      throw new Error(`Unknown Storybook story IDs: ${unknownIds.join(", ")}`);
    }
  }

  return sourceEntries
    .filter((entry) => isCaptureEntry(entry, includeDocs))
    .filter(
      (entry) =>
        !storyPrefix ||
        (typeof entry?.id === "string" && entry.id.startsWith(storyPrefix)),
    )
    .filter((entry) => storyIds.size === 0 || storyIds.has(entry?.id))
    .filter((entry) => matchesStoryGroup(entry, options.groups))
    .filter((entry) => typeof entry?.id === "string")
    .sort((left, right) => compareStable(left.id, right.id));
}

export function listStoryGroups(entries, options = {}) {
  const counts = new Map();
  const includeAncestors = options.includeAncestors !== false;
  const eligibleEntries = filterStoryEntries(entries, {
    includeDocs: options.includeDocs,
    storyPrefix: options.storyPrefix,
    storyIds: options.storyIds,
  });

  for (const entry of eligibleEntries) {
    const groupPath = getStoryGroup(entry);
    const segments = groupPath.split("/");
    const paths = includeAncestors
      ? segments.map((_, index) => segments.slice(0, index + 1).join("/"))
      : [groupPath];
    for (const path of paths) {
      const count = counts.get(path) ?? { path, stories: 0, docs: 0 };
      if (entry.type === "docs") count.docs += 1;
      else count.stories += 1;
      counts.set(path, count);
    }
  }

  return Array.from(counts.values())
    .map((group) => ({ ...group, total: group.stories + group.docs }))
    .sort((left, right) => compareStable(left.path, right.path));
}

export function formatStoryGroups(groups, { json = false } = {}) {
  if (json) return `${JSON.stringify(groups, null, 2)}\n`;
  if (!groups.length) return "No Storybook groups found.\n";

  return `${groups
    .map((group) => {
      const storyLabel = `${group.stories} ${group.stories === 1 ? "story" : "stories"}`;
      const docsLabel = group.docs
        ? `, ${group.docs} ${group.docs === 1 ? "doc" : "docs"}`
        : "";
      return `${group.path}\t${storyLabel}${docsLabel}`;
    })
    .join("\n")}\n`;
}

export function formatStoryEntries(entries, { json = false } = {}) {
  const normalized = (Array.isArray(entries) ? entries : []).map((entry) => ({
    id: entry.id,
    title: getStoryGroup(entry),
    name: entry.name ?? null,
    type: entry.type === "docs" ? "docs" : "story",
  }));
  if (json) return `${JSON.stringify(normalized, null, 2)}\n`;
  if (!normalized.length) return "No Storybook stories found.\n";

  return `${normalized
    .map((entry) =>
      [entry.id, entry.title, entry.name ?? "", entry.type]
        .map((value) => String(value).replace(/[\t\r\n]/g, " "))
        .join("\t"),
    )
    .join("\n")}\n`;
}
