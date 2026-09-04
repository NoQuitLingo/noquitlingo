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
      description={`Production semantic tokens and reusable Web components rendered in the ${colorScheme} color scheme.`}
    >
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
            The same theme ID selects CSS variables on Web and generated style
            maps on Mobile.
          </p>
        </div>
      </div>
    </StorySection>
  );
}

export const Light: Story = {
  parameters: { theme: "light" },
  render: () => <ThemeGallery />,
};

export const Dark: Story = {
  parameters: { theme: "dark" },
  render: () => <ThemeGallery />,
};
