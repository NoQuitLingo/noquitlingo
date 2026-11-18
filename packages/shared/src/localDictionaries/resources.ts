/** Explicit user assignments, relative to the linked discovery folder.
 * Discovery and publisher references never grant resource authority. */
export type DictionaryResourceAssignment = {
  kind: "file" | "directory";
  path: string;
};
export type DictionaryResourceGrant = {
  revision: string;
  assignments: DictionaryResourceAssignment[];
};
export const DICTIONARY_RESOURCE_ASSIGNMENT_LIMIT = 256;

/** This is a filesystem logical name, not a URL: do not decode it again. */
export function isDictionaryResourcePath(
  value: unknown,
  root = false,
): value is string {
  return (
    typeof value === "string" &&
    value.length <= 1024 &&
    ((root && value === "") ||
      (value.length > 0 &&
        !/[\u0000-\u001f\u007f\\:]/.test(value) &&
        value
          .split("/")
          .every((part) => part !== "" && part !== "." && part !== "..")))
  );
}

export function validateDictionaryResourceAssignments(
  value: unknown,
): DictionaryResourceAssignment[] {
  if (
    !Array.isArray(value) ||
    value.length > DICTIONARY_RESOURCE_ASSIGNMENT_LIMIT
  )
    throw new Error("invalid-request");
  const seen = new Set<string>();
  const assignments = value.map((item) => {
    if (
      !item ||
      typeof item !== "object" ||
      Array.isArray(item) ||
      Object.keys(item).length !== 2 ||
      !Object.prototype.hasOwnProperty.call(item, "kind") ||
      !Object.prototype.hasOwnProperty.call(item, "path") ||
      !["file", "directory"].includes(item.kind) ||
      !isDictionaryResourcePath(item.path, item.kind === "directory")
    )
      throw new Error("invalid-request");
    const key = `${item.kind}:${item.path}`;
    if (seen.has(key)) throw new Error("invalid-request");
    seen.add(key);
    return { kind: item.kind, path: item.path } as DictionaryResourceAssignment;
  });
  // Selection order is not precedence or a change in authority.
  return assignments.sort(
    (a, b) =>
      (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0) ||
      (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
  );
}

/** Absent legacy grants fail closed, including in the limited static viewer.
 * Directory assignments include future children; individual files do not. */
export function isDictionaryResourceAssigned(
  grant: DictionaryResourceGrant | undefined,
  path: string,
): boolean {
  if (!grant || !isDictionaryResourcePath(path)) return false;
  return grant.assignments.some((assignment) =>
    assignment.kind === "file"
      ? path === assignment.path
      : assignment.path === "" || path.startsWith(assignment.path + "/"),
  );
}
