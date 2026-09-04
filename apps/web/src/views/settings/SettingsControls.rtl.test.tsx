import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Toggle } from "./SettingsControls";

const noop = () => {};

describe("SettingsControls RTL layout", () => {
  it("moves the toggle thumb toward the matching inline edge", () => {
    const disabledHtml = renderToString(
      <Toggle value={false} onChange={noop} />,
    );
    expect(disabledHtml).toContain("ltr:translate-x-1");
    expect(disabledHtml).toContain("rtl:-translate-x-1");

    const enabledHtml = renderToString(<Toggle value onChange={noop} />);
    expect(enabledHtml).toContain("ltr:translate-x-7");
    expect(enabledHtml).toContain("rtl:-translate-x-7");
  });
});
