import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import type {
  DeviceCatalog,
  LocalDictionaryRequest,
  LocalDictionaryResponse,
} from "@noquitlingo/shared/local-dictionaries";
import StandaloneLookup from "./StandaloneLookup";

const settings = vi.hoisted(() => ({
  enabledDictionarySourceSelectionExplicit: true,
  enabledDictionarySourceIds: [],
  explanationLocale: "en-US",
}));
const admission = vi.hoisted(() => ({ scope: "test-account-a", epoch: 1 }));
vi.mock("../api/auth", () => ({ authFetch: vi.fn() }));
vi.mock("../components/layout/AppTopNav", () => ({ default: () => null }));
vi.mock("../context/GlobalContext", () => ({
  useGlobalState: () => ({ state: { settings } }),
}));
vi.mock("../lib/webClientCache", () => ({
  getWebClientCache: () => ({
    getScope: () => admission.scope,
    getAdmission: () => admission,
    subscribe: () => () => undefined,
  }),
}));
vi.mock("../components/Dictionary/DeviceDictionaryBody", () => ({
  DeviceDictionaryBody: ({
    body,
  }: {
    body: { documents: { headword: string }[] };
  }) => <p>{body.documents[0].headword}</p>,
}));

const catalog: DeviceCatalog = {
  supported: true,
  qualified: false,
  folders: [],
  sources: [
    {
      installationId: "qa-dictionary",
      folderId: "qa-folder",
      title: "QA dictionary",
      enabled: true,
      order: 0,
      revision: "r1",
      status: "ready",
      warnings: [],
      contentBytes: "0",
      indexBytes: "0",
      themeMode: "app",
    },
  ],
};

const request = vi.fn(
  async (input: LocalDictionaryRequest): Promise<LocalDictionaryResponse> => {
    if (input.operation === "catalog") return { status: "ok", data: catalog };
    if (input.operation !== "lookup") return { status: "ok", data: null };
    const source = {
      origin: "device" as const,
      installationId: input.installationId,
    };
    const revision = "r1";
    return {
      status: "ok",
      data:
        input.query === "apple barrel"
          ? {
              status: "found",
              source,
              revision,
              body: {
                kind: "html",
                total: 1,
                documents: [{ documentId: "qa-doc", headword: "Apple Barrel" }],
              },
            }
          : { status: "not-found", source, revision },
    };
  },
);

const openLookup = () =>
  render(
    <MemoryRouter initialEntries={["/nav?tool=lookup"]}>
      <StandaloneLookup />
    </MemoryRouter>,
  );
afterEach(() => {
  cleanup();
  delete window.noQuitLingoDesktop;
  localStorage.clear();
});

it("looks up exact expressions without showing or updating search history", async () => {
  const historyKey = `noquitlingo:standalone-lookup:v1::${admission.scope}`;
  const oldHistory = JSON.stringify(["a previous expression"]);
  localStorage.setItem(historyKey, oldHistory);
  window.noQuitLingoDesktop = {
    localDictionaries: {
      available: true,
      request,
      subscribe: () => () => undefined,
    },
  } as NonNullable<Window["noQuitLingoDesktop"]>;
  const submit = () =>
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
  const searchFor = (term: string) => {
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: term },
    });
    submit();
  };
  const first = openLookup();
  expect(screen.queryByText("Lookup History")).not.toBeInTheDocument();
  submit();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Enter a word or expression to look up.",
  );
  expect(request).not.toHaveBeenCalled();
  searchFor("  apple   barrel  ");
  expect(
    within(await screen.findByRole("region", { name: "Dictionary" })).getByText(
      "Apple Barrel",
    ),
  ).toBeVisible();
  searchFor("apple barrel bogus");
  expect(
    await screen.findByText("No match for this expression."),
  ).toBeVisible();
  first.unmount();

  openLookup();
  expect(screen.getByRole("searchbox")).toHaveValue("");
  expect(screen.queryByText("Lookup History")).not.toBeInTheDocument();
  expect(localStorage.getItem(historyKey)).toBe(oldHistory);
});

it("keeps a failed lookup quiet and retries the same expression through Search", async () => {
  const lookup = vi.fn(async (input: LocalDictionaryRequest) => {
    if (input.operation === "lookup" && !recovered)
      throw new Error("unavailable");
    return request(input);
  });
  let recovered = false;
  window.noQuitLingoDesktop = {
    localDictionaries: {
      available: true,
      request: lookup,
      subscribe: () => () => undefined,
    },
  } as NonNullable<Window["noQuitLingoDesktop"]>;
  openLookup();
  const search = screen.getByRole("button", { name: "Search" });
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "apple barrel" },
  });
  fireEvent.click(search);
  await waitFor(() => {
    expect(lookup).toHaveBeenCalledWith(
      expect.objectContaining({ operation: "lookup" }),
    );
    expect(screen.queryByRole("status")).toBeNull();
  });
  expect(screen.queryByText("Couldn't load definitions.")).toBeNull();
  expect(screen.queryByText("No match for this expression.")).toBeNull();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();

  recovered = true;
  fireEvent.click(search);
  expect(
    within(await screen.findByRole("region", { name: "Dictionary" })).getByText(
      "Apple Barrel",
    ),
  ).toBeVisible();
});
