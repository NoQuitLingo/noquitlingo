import type { Meta, StoryObj } from "@storybook/react-vite";

import { StorySection } from "../storybook-layout";

const meta = {
  title: "Foundations/Typography",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const TypeSystem: Story = {
  render: () => (
    <div className="space-y-5">
      <StorySection
        title="Reading Hierarchy"
        description="The Web app pairs serif reading headings with token-driven interface text."
      >
        <div className="space-y-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-text-muted">
              Serif display
            </p>
            <h1 className="mt-2 font-serif text-4xl font-bold leading-tight text-text-primary">
              Understanding a sentence one layer at a time
            </h1>
          </div>
          <p className="max-w-3xl font-serif text-lg leading-8 text-text-secondary">
            Good learning surfaces should make context, vocabulary, and review
            signals feel calm enough for long-form reading.
          </p>
        </div>
      </StorySection>
      <StorySection title="Interface Text">
        <div className="grid gap-4 md:grid-cols-3">
          <div className="rounded-xl border border-border bg-surface-raised p-4">
            <p className="font-sans text-sm font-semibold text-text-primary">
              Sans label
            </p>
            <p className="mt-2 text-sm leading-6 text-text-secondary">
              Used for controls, settings, cards, and most application chrome.
            </p>
          </div>
          <div className="rounded-xl border border-border bg-surface-raised p-4">
            <p className="font-serif text-xl font-bold text-text-primary">
              Serif title
            </p>
            <p className="mt-2 text-sm leading-6 text-text-secondary">
              Used where reading rhythm matters more than dense controls.
            </p>
          </div>
          <div className="rounded-xl border border-border bg-surface-raised p-4">
            <p className="font-mono text-xs uppercase tracking-widest text-text-muted">
              Mono metadata
            </p>
            <p className="mt-2 font-mono text-sm text-text-primary">
              CEFR B2 / 18 min / 42 cards
            </p>
          </div>
        </div>
      </StorySection>
    </div>
  ),
};
