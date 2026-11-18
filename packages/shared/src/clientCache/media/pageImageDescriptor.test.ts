import { expect, it } from "vitest";
import { createPageImageDescriptor } from "./pageImageDescriptor";

const revision = `sha256:${"a".repeat(64)}`;
const backend = "https://backend.test/prefix";
const url = () =>
  new URL(
    `${backend}/api/content/asset?${new URLSearchParams({
      source_id: "comic:book:0",
      path: "pages/10",
      document_revision: revision,
    })}`,
  );

it("keeps exact page/revision identity independent from credentials and retry counters", () => {
  const first = url();
  first.searchParams.set("token", "private-token");
  first.searchParams.set("retry", "3");
  first.searchParams.set("local_profile_id", "private-profile");
  const next = url();
  next.searchParams.set("access_token", "rotated-token");
  const descriptor = createPageImageDescriptor(first.href, backend);
  expect(descriptor).toBe(
    JSON.stringify(["page-image-v1", "comic:book:0", "pages/10", revision]),
  );
  expect(descriptor).toBe(createPageImageDescriptor(next.href, backend));
  expect(descriptor).not.toMatch(/private|rotated|retry|https/);
  for (const [key, value] of [
    ["source_id", "pdf:other:0"],
    ["path", "pages/11"],
    ["document_revision", `sha256:${"b".repeat(64)}`],
  ]) {
    const changed = url();
    changed.searchParams.set(key, value);
    expect(createPageImageDescriptor(changed.href, backend)).not.toBe(
      descriptor,
    );
  }
});

it.each([
  ["source_id", "epub:book:0"],
  ["source_id", "comic:bad\n:0"],
  ["path", "pages/../0"],
  ["path", "document"],
  ["path", "pages/00"],
  ["document_revision", "legacy-mtime"],
  ["sig", "private"],
])("rejects a non-page or unversioned representation (%s=%s)", (key, value) => {
  const invalid = url();
  invalid.searchParams.set(key, value);
  expect(createPageImageDescriptor(invalid.href, backend)).toBeNull();
});

it("rejects other origins, other deployment prefixes and ambiguous duplicate parameters", () => {
  expect(
    createPageImageDescriptor(url().href, "https://other.test/prefix"),
  ).toBeNull();
  expect(
    createPageImageDescriptor(url().href, "https://backend.test"),
  ).toBeNull();
  const duplicate = url();
  duplicate.searchParams.append("path", "pages/20");
  expect(createPageImageDescriptor(duplicate.href, backend)).toBeNull();
});
