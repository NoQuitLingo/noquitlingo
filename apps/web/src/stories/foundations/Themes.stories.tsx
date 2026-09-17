import type { Meta, StoryObj } from "@storybook/react-vite";
import { BookOpen, Search } from "lucide-react";

import { Badge, Button, Card, Input, Select, Tag } from "../../components/ui";
import { useWebTheme } from "../../theme";
import { StorySection } from "../storybook-layout";

const meta = {
  title: "Foundations/Themes",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function ThemeGallery() {
  const { themeId, colorScheme } = useWebTheme();

  return (
    <StorySection
      title={`${themeId === "light" ? "Light" : "Dark"} theme`}
      description={`Neutral chrome in the ${colorScheme} color scheme; learning and status accents remain unchanged.`}
    >
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[
          ["Canvas", "bg-surface-canvas text-text-primary"],
          ["Card / popover", "bg-surface-card text-text-primary"],
          ["Muted surface", "bg-surface-subtle text-text-secondary"],
          ["Primary action", "bg-action-primary-bg text-action-primary-fg"],
        ].map(([label, classes]) => (
          <div
            key={label}
            className={`rounded-xl border border-border p-4 ${classes}`}
          >
            {label}
          </div>
        ))}
      </div>
      <div className="grid gap-5 lg:grid-cols-2">
        <Card
          variant="elevated"
          title="Continue learning"
          subtitle="A representative product surface using generated semantic roles."
          actions={
            <>
              <Button icon={BookOpen}>Open lesson</Button>
              <Button variant="outline">View details</Button>
            </>
          }
        >
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2">
              <Badge variant="primary">In progress</Badge>
              <Badge variant="success">Synced</Badge>
              <Badge variant="warning">Due today</Badge>
              <Badge variant="danger">Needs attention</Badge>
            </div>
            <p>
              Review subtle text, borders, translucent surfaces, focus rings,
              and status contrast without a Storybook-only palette.
            </p>
          </div>
        </Card>

        <Card
          variant="default"
          title="Controls"
          subtitle="Inputs and actions inherit the active scoped theme."
        >
          <div className="space-y-4">
            <Input
              aria-label="Search vocabulary"
              icon={Search}
              placeholder="Search vocabulary"
            />
            <Select
              aria-label="Review mode"
              defaultValue="reading"
              options={[
                { value: "reading", label: "Reading review" },
                { value: "sentence", label: "Sentence review" },
              ]}
            />
            <div className="flex flex-wrap gap-2">
              <Button size="sm">Primary</Button>
              <Button size="sm" variant="secondary">
                Secondary
              </Button>
              <Button size="sm" variant="ghost">
                Ghost
              </Button>
              <Button size="sm" variant="danger">
                Destructive
              </Button>
            </div>
          </div>
        </Card>

        <Card variant="outline" title="Learning accents">
          <div className="flex flex-wrap gap-2">
            <Tag color="green">Vocabulary</Tag>
            <Tag color="cyan">Listening</Tag>
            <Tag color="amber">Review</Tag>
            <Tag color="pink">Weak point</Tag>
          </div>
        </Card>

        <div className="rounded-2xl border border-border bg-surface-subtle p-6">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-text-muted">
            Theme contract
          </p>
          <p className="mt-2 text-lg font-semibold text-text-primary">
            {themeId} / {colorScheme}
          </p>
          <p className="mt-2 text-sm text-text-secondary">
            Web and Desktop use the Neutral palette. Mobile retains its own
            generated values under the same light and dark theme IDs.
          </p>
        </div>
      </div>
    </StorySection>
  );
}

function ButtonGallery() {
  return (
    <StorySection
      title="Button interactions"
      description="Real shared buttons: hover, press, and Tab to review neutral feedback. Disabled and loading actions remain inert."
    >
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-surface-card p-6">
        <Button>Primary action</Button>
        <Button variant="secondary">Secondary action</Button>
        <Button variant="outline">Outline action</Button>
        <Button variant="ghost">Ghost action</Button>
        <Button variant="text">Text action</Button>
        <Button variant="danger">Destructive action</Button>
        <Button disabled>Disabled action</Button>
        <Button isLoading>Loading action</Button>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm">Small</Button>
        <Button size="md">Default</Button>
        <Button size="lg">Large</Button>
        <Button size="icon" variant="outline" aria-label="Search">
          <Search className="h-4 w-4" />
        </Button>
      </div>
    </StorySection>
  );
}

export const ButtonsLight: Story = {
  parameters: { theme: "light" },
  render: () => <ButtonGallery />,
};

export const ButtonsDark: Story = {
  parameters: { theme: "dark" },
  render: () => <ButtonGallery />,
};

export const Light: Story = {
  parameters: { theme: "light" },
  render: () => <ThemeGallery />,
};

export const Dark: Story = {
  parameters: { theme: "dark" },
  render: () => <ThemeGallery />,
};
