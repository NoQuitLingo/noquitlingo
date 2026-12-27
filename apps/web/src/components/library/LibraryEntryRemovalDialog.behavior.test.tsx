import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { authService } from "@noquitlingo/api";
import { useLibraryEntryRemoval } from "@noquitlingo/shared";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@noquitlingo/shared/client-cache";
import { getWebI18nRuntime } from "../../i18n/webI18n";
import { LibraryEntryRemovalDialog } from "./LibraryEntryRemovalDialog";

let cache: ClientReadCache;
const onRemoved = vi.fn();
const onFailure = vi.fn();
const target = {
  kind: "reading" as const,
  itemId: "exact / id",
  title: "My book",
};
const t = () => getWebI18nRuntime().t.bind(getWebI18nRuntime());

function Harness() {
  const removal = useLibraryEntryRemoval({ cache, onRemoved, onFailure });
  return (
    <>
      <button type="button" onClick={() => removal.actions.request(target)}>
        Choose book
      </button>
      <LibraryEntryRemovalDialog removal={removal} />
    </>
  );
}

beforeEach(() => {
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope("removal-dialog-a");
  onRemoved.mockReset();
  onFailure.mockReset();
});
afterEach(() => {
  cache.dispose();
  vi.restoreAllMocks();
});

it("contains focus, restores the trigger, and cancels by Escape or Cancel without a request", async () => {
  const request = vi.spyOn(authService, "authFetch");
  const user = userEvent.setup();
  render(<Harness />);
  const trigger = screen.getByRole("button", { name: "Choose book" });
  await user.click(trigger);
  const dialog = screen.getByRole("dialog", {
    name: t()("content:libraryRemoval.title"),
  });
  expect(within(dialog).getByText(target.title)).toBeVisible();
  expect(dialog).toHaveTextContent(
    t()("content:libraryRemoval.message", { title: target.title }),
  );
  expect(dialog.textContent?.match(/My book/g)).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Close dialog" })).toHaveFocus();
  await user.tab({ shift: true });
  expect(
    within(dialog).getByRole("button", {
      name: t()("content:libraryRemoval.confirm"),
    }),
  ).toHaveFocus();
  await user.tab();
  expect(screen.getByRole("button", { name: "Close dialog" })).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(trigger).toHaveFocus();
  await user.click(trigger);
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(trigger).toHaveFocus();
  expect(request).not.toHaveBeenCalled();
});

it("coalesces confirms, disables all pending controls, and retries the exact selection after a safe failure", async () => {
  let reject!: (error: Error) => void;
  const request = vi
    .spyOn(authService, "authFetch")
    .mockImplementationOnce(
      () =>
        new Promise<Response>((_, fail) => {
          reject = fail;
        }),
    )
    .mockResolvedValueOnce(
      Response.json({
        kind: "reading",
        item_id: target.itemId,
        status: "removed",
      }),
    );
  const user = userEvent.setup();
  render(<Harness />);
  await user.click(screen.getByRole("button", { name: "Choose book" }));
  const confirm = screen.getByRole("button", {
    name: t()("content:libraryRemoval.confirm"),
  });
  await act(async () => {
    fireEvent.click(confirm);
    fireEvent.click(confirm);
  });
  expect(request).toHaveBeenCalledTimes(1);
  const signal = request.mock.calls[0][1]?.signal;
  expect(signal).toBeInstanceOf(AbortSignal);
  expect(request).toHaveBeenCalledWith(
    `/api/content/library-entries/reading/${encodeURIComponent(target.itemId)}`,
    { method: "DELETE", signal },
  );
  const dialog = screen.getByRole("dialog");
  within(dialog)
    .getAllByRole("button")
    .forEach((button) => expect(button).toBeDisabled());
  expect(
    within(dialog).getByRole("button", {
      name: t()("content:libraryRemoval.pending"),
    }),
  ).toBeDisabled();
  await user.keyboard("{Escape}");
  expect(screen.getByRole("dialog")).toBe(dialog);
  await act(async () =>
    reject(
      new Error(
        "https://private.example?token=secret /private/file stacktrace",
      ),
    ),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    t()("content:libraryRemoval.failed"),
  );
  expect(document.body.textContent).not.toMatch(
    /private\.example|token=secret|\/private\/file|stacktrace/,
  );
  expect(onFailure).toHaveBeenCalledWith(
    expect.any(Error),
    expect.objectContaining({ target, signal }),
  );
  expect(onRemoved).not.toHaveBeenCalled();
  await user.click(
    within(dialog).getByRole("button", {
      name: t()("content:libraryRemoval.confirm"),
    }),
  );
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1][1]?.signal).toBe(signal);
  expect(onRemoved).toHaveBeenCalledExactlyOnceWith(target);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("withdraws an old account's pending dialog and ignores its late completion", async () => {
  let finish!: (response: Response) => void;
  const request = vi.spyOn(authService, "authFetch").mockImplementation(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  const user = userEvent.setup();
  render(<Harness />);
  await user.click(screen.getByRole("button", { name: "Choose book" }));
  await user.click(
    screen.getByRole("button", { name: t()("content:libraryRemoval.confirm") }),
  );
  const signal = request.mock.calls[0][1]?.signal;
  act(() => {
    cache.setScope("removal-dialog-b");
    cache.setScope("removal-dialog-a");
  });
  expect(signal?.aborted).toBe(true);
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () =>
    finish(
      Response.json({
        kind: "reading",
        item_id: target.itemId,
        status: "removed",
      }),
    ),
  );
  expect(onRemoved).not.toHaveBeenCalled();
  expect(onFailure).not.toHaveBeenCalled();
});
