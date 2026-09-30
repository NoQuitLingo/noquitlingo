import { useEffect, useLayoutEffect, useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useI18n } from "@lumoralingo/i18n/react";
import type { LibraryEntryRemovalSelection } from "@lumoralingo/shared";
import { LibraryEntryRemovalDialog } from "../../components/library/LibraryEntryRemovalDialog";
import { applyWebTheme, useWebTheme } from "../../theme";

const meta = {
  title: "Patterns/Web/Library Removal",
  parameters: { layout: "fullscreen" },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

function RemovalPreview({
  phase = "confirmation",
}: {
  phase?: "confirmation" | "busy" | "failure";
}) {
  const { t } = useI18n();
  const { themeId } = useWebTheme();
  const [selection, setSelection] =
    useState<LibraryEntryRemovalSelection | null>(() => ({
      target: {
        kind: "reading",
        itemId: "storybook-book",
        title: "A Quiet Garden — 静かな庭",
      },
      signal: new AbortController().signal,
    }));
  const [busy, setBusy] = useState(phase === "busy");
  useLayoutEffect(() => {
    const target = document.body;
    const previousTheme = target.getAttribute("data-theme");
    const previousScheme = target.style.colorScheme;
    applyWebTheme(target, themeId);
    return () => {
      if (previousTheme === null) target.removeAttribute("data-theme");
      else target.setAttribute("data-theme", previousTheme);
      target.style.colorScheme = previousScheme;
    };
  }, [themeId]);
  // Demonstrate the locked state, then allow dismissal. No transport or timers
  // from the product mutation owner are installed in this visual fixture.
  useEffect(() => {
    if (!busy) return;
    const timer = setTimeout(() => setBusy(false), 6000);
    return () => clearTimeout(timer);
  }, [busy]);
  return (
    <div className="p-6">
      <button
        type="button"
        className="rounded-md border border-border-default px-4 py-3 text-text-primary"
        onClick={() => {
          setSelection({
            target: {
              kind: "reading",
              itemId: "storybook-book",
              title: "A Quiet Garden — 静かな庭",
            },
            signal: new AbortController().signal,
          });
          setBusy(phase === "busy");
        }}
      >
        {t("content:libraryRemoval.action")}
      </button>
      <LibraryEntryRemovalDialog
        removal={{
          data: { selection, isRemoving: busy, failed: phase === "failure" },
          actions: {
            request: () => {},
            cancel: () => setSelection(null),
            confirm: async () => {
              setSelection(null);
            },
          },
        }}
      />
    </div>
  );
}
export const ConfirmationLight: Story = {
  parameters: { theme: "light" },
  render: () => <RemovalPreview />,
};
export const ConfirmationDark: Story = {
  parameters: { theme: "dark" },
  render: () => <RemovalPreview />,
};
export const RemovingLight: Story = {
  parameters: { theme: "light" },
  render: () => <RemovalPreview phase="busy" />,
};
export const RemovingDark: Story = {
  parameters: { theme: "dark" },
  render: () => <RemovalPreview phase="busy" />,
};
export const RetryLight: Story = {
  parameters: { theme: "light" },
  render: () => <RemovalPreview phase="failure" />,
};
export const RetryDark: Story = {
  parameters: { theme: "dark" },
  render: () => <RemovalPreview phase="failure" />,
};
