import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import NavSetupGuide, { type NavSetupGuideProps } from "./NavSetupGuide";

const props: NavSetupGuideProps = {
  storageKey: "home-setup-v1:backend:account-a",
  hasContent: false,
  hasHistory: false,
  refreshing: false,
  onFindPodcast: vi.fn(),
  onOpenLibrary: vi.fn(),
  onRefresh: vi.fn(),
};

describe("NavSetupGuide", () => {
  beforeEach(() => localStorage.clear());
  it("collapses accessibly and restores its actions", async () => {
    const user = userEvent.setup();
    render(<NavSetupGuide {...props} />);
    await user.click(
      screen.getByRole("button", { name: "Collapse setup guide" }),
    );
    expect(
      screen.queryByRole("button", { name: "Add a book" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Expand setup guide" }),
    ).toHaveAttribute("aria-expanded", "false");
    await user.click(
      screen.getByRole("button", { name: "Expand setup guide" }),
    );
    expect(screen.getByRole("button", { name: "Add a book" })).toBeVisible();
  });
  it("persists dismissal across visits, keeps a fallback, and isolates accounts", async () => {
    const user = userEvent.setup();
    const view = render(<NavSetupGuide {...props} />);
    await user.click(
      screen.getByRole("button", { name: "I’ll do this later" }),
    );
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add a book" })).toBeVisible();
    view.unmount();
    const next = render(<NavSetupGuide {...props} />);
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    next.rerender(
      <NavSetupGuide
        {...props}
        key="b"
        storageKey="home-setup-v1:backend:account-b"
      />,
    );
    expect(screen.getByRole("progressbar")).toBeVisible();
    next.rerender(<NavSetupGuide {...props} key="a" />);
    await user.click(screen.getByRole("button", { name: "Show setup guide" }));
    expect(screen.getByRole("progressbar")).toBeVisible();
  });
  it("does not reset dismissal when content is removed", () => {
    const view = render(<NavSetupGuide {...props} hasContent />);
    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss setup guide" }),
    );
    view.rerender(<NavSetupGuide {...props} />);
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Find a podcast" }),
    ).toBeVisible();
  });
  it("keeps adding books and finding podcasts reachable when content already exists", () => {
    render(<NavSetupGuide {...props} hasContent />);
    fireEvent.click(screen.getByRole("button", { name: "Find a podcast" }));
    expect(props.onFindPodcast).toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss setup guide" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Add a book" }));
    expect(screen.getByText("library/books")).toBeVisible();
  });
  it("retires setup for actual activity, not for the open-library click", () => {
    const view = render(<NavSetupGuide {...props} hasContent />);
    fireEvent.click(screen.getByRole("button", { name: "Open your library" }));
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "1",
    );
    expect(localStorage.getItem(props.storageKey!)).toBeNull();
    view.rerender(<NavSetupGuide {...props} hasContent hasHistory />);
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    view.rerender(<NavSetupGuide {...props} />);
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(localStorage.getItem(props.storageKey!)).toBe("dismissed");
  });
  it("keeps the refresh disabled while a request is pending", () => {
    render(<NavSetupGuide {...props} refreshing />);
    fireEvent.click(screen.getByRole("button", { name: "Add a book" }));
    expect(screen.getByRole("button", { name: "Refresh" })).toBeDisabled();
  });
  it("remains usable when storage is unavailable", () => {
    const write = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("Storage blocked");
    });
    render(<NavSetupGuide {...props} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss setup guide" }),
    );
    expect(
      screen.getByRole("button", { name: "Show setup guide" }),
    ).toBeVisible();
    write.mockRestore();
  });
});
