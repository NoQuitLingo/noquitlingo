const SENSITIVE_RESOURCE_LABEL_PATTERN =
  /(?:access[_-]?token|api[_-]?key|authorization|password|secret|token)\s*=/i;

export function getSafeResourceLabel(value?: string | null): string {
  const trimmed = value?.trim();
  if (!trimmed || SENSITIVE_RESOURCE_LABEL_PATTERN.test(trimmed)) return "";

  const withoutQuery = trimmed.split(/[?#]/, 1)[0] || "";
  const basename = withoutQuery.split(/[\\/]/).filter(Boolean).at(-1) || "";
  if (!basename || SENSITIVE_RESOURCE_LABEL_PATTERN.test(basename)) return "";

  return basename
    .replace(/\.[^.]+$/, "")
    .replace(/[._-]+/g, " ")
    .trim();
}
