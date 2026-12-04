import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import type {
  DeviceCatalog,
  LocalDictionaryRequest,
  LocalDictionaryResponse,
} from "@lumoralingo/shared/local-dictionaries";
import StandaloneLookup from "./StandaloneLookup";

const settings = vi.hoisted(() => ({
  enabledDictionarySourceSelectionExplicit: true,
  enabledDictionarySourceIds: [],
  explanationLocale: "en-US",
}));
const admission = vi.hoisted(() => ({
  value: { scope: "test-account-a", epoch: 1 },
}));
vi.mock("../api/auth", () => ({ authFetch: vi.fn() }));
vi.mock("../components/layout/AppTopNav", () => ({ default: () => null }));
vi.mock("../context/GlobalContext", () => ({
  useGlobalState: () => ({ state: { settings } }),
}));
vi.mock("../lib/webClientCache", () => ({
  getWebClientCache: () => ({
    getScope: () => admission.value.scope,
    getAdmission: () => admission.value,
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
  delete window.lumoraDesktop;
  localStorage.clear();
});

it("looks up an exact expression, reports empty/missing, and recalls only the active account's search history", async () => {
  window.lumoraDesktop = {
    localDictionaries: {
      available: true,
      request,
      subscribe: () => () => undefined,
    },
  } as NonNullable<Window["lumoraDesktop"]>;
  const submit = () =>
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
  const searchFor = (term: string) => {
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: term },
    });
    submit();
  };
  const first = openLookup();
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

  const reopened = openLookup();
  expect(screen.getByRole("searchbox")).toHaveValue("");
  fireEvent.click(screen.getByText("Lookup History"));
  fireEvent.click(screen.getByRole("button", { name: /^apple barrel$/ }));
  expect(
    await screen.findByText("Apple Barrel", { exact: true, selector: "p" }),
  ).toBeVisible();
  reopened.unmount();

  admission.value = { scope: "test-account-b", epoch: 2 };
  openLookup();
  expect(screen.queryByText("Lookup History")).not.toBeInTheDocument();
});
