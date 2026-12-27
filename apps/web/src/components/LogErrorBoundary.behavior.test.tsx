import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import LogErrorBoundary from "./LogErrorBoundary";

afterEach(() => {
  vi.restoreAllMocks();
});

function BrokenView(): never {
  throw new Error("private implementation detail");
}

describe("LogErrorBoundary", () => {
  it("shows calm recovery copy without making a diagnostics-upload claim", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    render(
      <LogErrorBoundary>
        <BrokenView />
      </LogErrorBoundary>,
    );

    expect(
      screen.getByRole("heading", { name: "NoQuitLingo needs to reload" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Reload NoQuitLingo" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/most recently saved progress/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/headquarters/i)).not.toBeInTheDocument();
    expect(
      screen.queryByText(/critical system failure/i),
    ).not.toBeInTheDocument();
  });
});
