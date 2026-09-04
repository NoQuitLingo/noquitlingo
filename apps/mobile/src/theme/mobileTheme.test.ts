import { describe, expect, it } from "vitest";

import { createThemedStyles, getMobileTheme } from "./mobileTheme";

describe("mobile theme registry", () => {
  it("selects matching semantic tokens and component styles", () => {
    const light = getMobileTheme("light");
    const dark = getMobileTheme("dark");

    expect(light.themeId).toBe("light");
    expect(light.colorScheme).toBe("light");
    expect(dark.themeId).toBe("dark");
    expect(dark.colorScheme).toBe("dark");
    expect(dark.colors.surface.canvas).not.toBe(light.colors.surface.canvas);
    expect(dark.surfaces.page.backgroundColor).toBe(dark.colors.surface.canvas);
    expect(dark.statusViewStyle("danger")).toEqual({
      backgroundColor: dark.statusStyles.danger.backgroundColor,
      borderColor: dark.statusStyles.danger.borderColor,
    });
    expect(dark.statusTextStyle("danger")).toEqual({
      color: dark.statusStyles.danger.textColor,
    });
  });

  it("builds static StyleSheets for every registered theme", () => {
    const styles = createThemedStyles((theme) => ({
      label: { color: theme.colors.text.primary },
    }));

    expect(styles.light.label.color).toBe(
      getMobileTheme("light").colors.text.primary,
    );
    expect(styles.dark.label.color).toBe(
      getMobileTheme("dark").colors.text.primary,
    );
  });
});
