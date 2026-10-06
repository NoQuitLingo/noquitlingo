import { expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  loadExpoFileSystem: vi.fn(),
  loadNativeFetch: vi.fn(),
}));

vi.mock("expo-file-system", () => {
  mocks.loadExpoFileSystem();
  return { File: class ExpoFileMock {} };
});

vi.mock("whatwg-fetch", () => {
  mocks.loadNativeFetch();
  return { fetch: vi.fn() };
});

import { getMobileContentUploadPickerOptions } from "./contentUploads";

it("does not load the native file module just to expose upload actions", () => {
  expect(getMobileContentUploadPickerOptions().multiple).toBe(true);
  expect(mocks.loadExpoFileSystem).not.toHaveBeenCalled();
  expect(mocks.loadNativeFetch).not.toHaveBeenCalled();
});
