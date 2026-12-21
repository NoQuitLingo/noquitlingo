import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import meta, {
  CapacityErrorRetryLight,
  RestrictedRetryLight,
} from "./PdfAnnotations.stories";

describe("PDF annotation story lifecycle", () => {
  it("removes the real notice on retry, restores it on reset, and isolates story state", async () => {
    const user = userEvent.setup();
    const view = render(meta.render(RestrictedRetryLight.args));
    expect(screen.getByRole("status")).toHaveTextContent(
      "Your highlights are kept on this device.",
    );

    const retry = screen.getByRole("button", { name: "Reload highlights" });
    expect(retry).toHaveTextContent(/^$/);
    await user.click(retry);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Reload highlights" }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Reset fixture" }));
    expect(screen.getByRole("status")).toHaveTextContent(
      "Your highlights are kept on this device. Check your access.",
    );
    await user.click(screen.getByRole("button", { name: "Reload highlights" }));

    view.rerender(meta.render(CapacityErrorRetryLight.args));
    expect(screen.getByRole("status")).toHaveTextContent(
      "The originals are unchanged.",
    );
    await user.click(screen.getByRole("button", { name: "Reload highlights" }));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    view.unmount();

    render(meta.render(CapacityErrorRetryLight.args));
    expect(screen.getByRole("status")).toHaveTextContent(
      "These highlights exceed this device's limit.",
    );
  });
});
