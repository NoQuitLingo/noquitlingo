import { Check, Search } from "lucide-react";
import type { Meta, StoryObj } from "@storybook/react-vite";

import { Badge, Button, Input, Select, Tag } from "../../components/ui";
import { StorySection } from "../storybook-layout";

const recordAction = (value?: unknown) => {
  void value;
};

const meta = {
  title: "Components/Web/Controls",
  component: Button,
  parameters: { layout: "fullscreen" },
  args: {
    children: "Start learning",
    variant: "primary",
    size: "md",
    fullWidth: false,
    isLoading: false,
  },
  argTypes: {
    variant: {
      control: "select",
      options: ["primary", "secondary", "outline", "ghost", "danger", "text"],
    },
    size: {
      control: "select",
      options: ["sm", "md", "lg", "icon"],
    },
  },
} satisfies Meta<typeof Button>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ButtonPlayground: Story = {};

export const ControlGallery: Story = {
  render: () => (
    <div className="space-y-5">
      <StorySection
        title="Buttons"
        description="Real Button variants, sizes, loading, and disabled states."
      >
        <div className="flex flex-wrap items-center gap-3">
          {(
            [
              "primary",
              "secondary",
              "outline",
              "ghost",
              "danger",
              "text",
            ] as const
          ).map((variant) => (
            <Button key={variant} variant={variant} onClick={recordAction}>
              {variant}
            </Button>
          ))}
          <Button icon={Check} onClick={recordAction}>
            With icon
          </Button>
          <Button isLoading onClick={recordAction}>
            Loading
          </Button>
          <Button disabled onClick={recordAction}>
            Disabled
          </Button>
        </div>
      </StorySection>
      <StorySection title="Inputs And Selects">
        <div className="grid gap-6 md:grid-cols-2">
          <Input icon={Search} placeholder="Search saved vocabulary" />
          <Input
            placeholder="Example with validation"
            error="Choose a source first"
          />
          <Select
            label="Review mode"
            defaultValue="mixed"
            options={[
              { value: "mixed", label: "Mixed review" },
              { value: "reading", label: "Reading" },
              { value: "podcast", label: "Podcast" },
            ]}
          />
          <Select
            label="Disabled select"
            disabled
            options={[{ value: "disabled", label: "Unavailable" }]}
          />
        </div>
      </StorySection>
      <StorySection title="Badges And Tags">
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {(
              ["default", "primary", "success", "warning", "danger"] as const
            ).map((variant) => (
              <Badge key={variant} variant={variant}>
                {variant}
              </Badge>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            {(["green", "pink", "cyan", "amber", "gray"] as const).map(
              (color) => (
                <Tag key={color} color={color}>
                  {color}
                </Tag>
              ),
            )}
          </div>
        </div>
      </StorySection>
    </div>
  ),
};
