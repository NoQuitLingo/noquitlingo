import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { DictionaryRuntimeBody } from "./DictionaryRuntimeBody";
import type {
  DictionaryRuntimeEvent,
  DictionaryRuntimePort,
  DictionaryRuntimeResponse,
  LocalDictionaryPort,
} from "@lumoralingo/shared/local-dictionaries";
const body = {
  kind: "html" as const,
  documents: [{ documentId: "doc", headword: "apple" }],
  total: 1,
};
vi.mock("@lumoralingo/shared/local-dictionaries/entries-view-model", () => ({
  useDeviceDictionaryEntries: () => ({
    data: { body, document: body.documents[0], pending: false },
    actions: {},
  }),
}));
// The native port is mocked here; theme resolution is tested separately.
const theme = {
  background: "var(--color-surface-canvas)",
  foreground: "var(--color-text-primary)",
  border: "var(--color-border-default)",
  link: "var(--color-action-primary-bg)",
  fontFamily: "Arial",
  fontSize: 16,
  lineHeight: 1.5,
  colorScheme: "light" as const,
};
const port: LocalDictionaryPort = {
  request: async () => ({ status: "ok", data: null }),
  subscribe: () => () => {},
};
beforeEach(() =>
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  ),
);
afterEach(() => vi.unstubAllGlobals());
describe("native publisher popup controller", () => {
  it("requires a trusted click for entry suggestions and retires its exact view on unmount", async () => {
    let notify!: (event: DictionaryRuntimeEvent) => void;
    const request = vi.fn<DictionaryRuntimePort["request"]>(async () => ({
      status: "ok",
    }));
    const runtime: DictionaryRuntimePort = {
      available: true,
      request,
      subscribe: (fn) => {
        notify = fn;
        return () => {};
      },
    };
    const lookup = vi.fn();
    const view = render(
      <DictionaryRuntimeBody
        port={port}
        runtime={runtime}
        installationId="source"
        revision="rev"
        body={body}
        query="apple"
        theme={theme}
        onLookupTerm={lookup}
      />,
    );
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        expect.objectContaining({ operation: "open", documentId: "doc" }),
      ),
    );
    const first = request.mock.calls.find(([r]) => r.operation === "open")![0];
    act(() => notify({ type: "entry", viewId: first.viewId, term: "US" }));
    expect(lookup).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Look up US" }));
    expect(lookup).toHaveBeenCalledWith(
      "US",
      expect.objectContaining({ dictionarySourceId: "device:source" }),
    );
    view.unmount();
    expect(request).toHaveBeenCalledWith({
      operation: "close",
      viewId: first.viewId,
    });
  });
  it("does not reveal a retired view when open completes late", async () => {
    let notify!: (event: DictionaryRuntimeEvent) => void;
    let complete!: (response: DictionaryRuntimeResponse) => void;
    const request = vi.fn<DictionaryRuntimePort["request"]>((r) =>
      r.operation === "open"
        ? new Promise((resolve) => {
            complete = resolve;
          })
        : Promise.resolve({ status: "ok" }),
    );
    const runtime: DictionaryRuntimePort = {
      available: true,
      request,
      subscribe: (fn) => {
        notify = fn;
        return () => {};
      },
    };
    render(
      <DictionaryRuntimeBody
        port={port}
        runtime={runtime}
        installationId="source"
        revision="rev"
        body={body}
        query="apple"
        theme={theme}
      />,
    );
    const first = request.mock.calls.find(([r]) => r.operation === "open")![0];
    act(() =>
      notify({ type: "failed", viewId: first.viewId, code: "worker-failed" }),
    );
    await act(async () => complete({ status: "ok" }));
    expect(screen.getByText("Couldn't load definitions.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
  });
});
