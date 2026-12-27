import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { message, type MessageDescriptor } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";

import { Button } from "../../components/ui";
import {
  PdfAnnotationNotice,
  PdfAnnotationStatus,
} from "../../views/pdf/PdfAnnotationNotice";

type Scenario =
  | "conflict"
  | "restricted"
  | "refresh-failed"
  | "capacity"
  | "pending-marker"
  | "conflict-marker"
  | "restricted-marker";

// These are the descriptors emitted by the annotation owner. Importing the
// reader hook here would pull persistence and account services into the fixture.
const errors: Partial<Record<Scenario, MessageDescriptor>> = {
  "refresh-failed": message("content:pdf.highlightsRefreshFailed"),
  capacity: message("content:pdf.highlightCapacity"),
};
const markers = {
  "pending-marker": "pending",
  "conflict-marker": "conflict",
  "restricted-marker": "restricted",
} as const;

function PdfAnnotationsFixture({ scenario }: { scenario: Scenario }) {
  const { t } = useI18n();
  const [recovered, setRecovered] = useState(false);
  const marker =
    scenario in markers ? markers[scenario as keyof typeof markers] : undefined;
  const issue =
    scenario === "conflict" || scenario === "restricted" ? scenario : undefined;

  return (
    <div className="mx-auto max-w-xl space-y-4">
      <h2 className="text-base font-medium text-text-primary">
        {t("content:pdf.highlights")}
      </h2>
      {marker ? (
        <PdfAnnotationStatus status={marker} />
      ) : (
        <>
          <PdfAnnotationNotice
            issue={recovered ? undefined : issue}
            error={recovered ? undefined : errors[scenario]}
            onRetry={() => setRecovered(true)}
          />
          <div
            role="group"
            aria-label="Fixture controls"
            className="border-t border-border pt-4"
          >
            <Button
              variant="outline"
              size="sm"
              onClick={() => setRecovered(false)}
            >
              Reset fixture
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

const meta = {
  title: "Patterns/Web/PDF Annotations",
  component: PdfAnnotationsFixture,
  parameters: {
    layout: "padded",
    docs: {
      description: {
        component:
          "Production annotation notices and per-highlight markers, independent of the PDF document, worker, and persistence. Notices stay visible until interaction. Retry models a successful local response by clearing the notice; Reset fixture restores it. Marker stories are static and pending writes have no notice banner. Conflict is the real Reload document action: it reloads the Storybook preview iframe and returns to the conflict fixture, without calling onRetry or demonstrating document recovery.",
      },
    },
  },
  render: (args) => <PdfAnnotationsFixture key={args.scenario} {...args} />,
} satisfies Meta<typeof PdfAnnotationsFixture>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ConflictReloadLight = {
  args: { scenario: "conflict" },
  parameters: {
    theme: "light",
    docs: {
      description: {
        story:
          "Reload document invokes the production window.location.reload(). It reloads this preview and restores the conflict; no PDF revision is fetched or recovered.",
      },
    },
  },
} satisfies Story;
export const ConflictReloadDark = {
  ...ConflictReloadLight,
  parameters: { ...ConflictReloadLight.parameters, theme: "dark" },
} satisfies Story;
export const RestrictedRetryLight = {
  args: { scenario: "restricted" },
  parameters: { theme: "light" },
} satisfies Story;
export const RestrictedRetryDark = {
  ...RestrictedRetryLight,
  parameters: { theme: "dark" },
} satisfies Story;
export const RefreshErrorRetryLight = {
  args: { scenario: "refresh-failed" },
  parameters: { theme: "light" },
} satisfies Story;
export const RefreshErrorRetryDark = {
  ...RefreshErrorRetryLight,
  parameters: { theme: "dark" },
} satisfies Story;
export const CapacityErrorRetryLight = {
  args: { scenario: "capacity" },
  parameters: {
    theme: "light",
    docs: {
      description: {
        story:
          "The fixed capacity error emitted by annotationFailureMessage, preserving the original-highlight copy. Retry only models an already-resolved local response; it does not increase storage or change original highlights.",
      },
    },
  },
} satisfies Story;
export const CapacityErrorRetryDark = {
  ...CapacityErrorRetryLight,
  parameters: { ...CapacityErrorRetryLight.parameters, theme: "dark" },
} satisfies Story;
export const PendingMarkerLight = {
  args: { scenario: "pending-marker" },
  parameters: { theme: "light" },
} satisfies Story;
export const PendingMarkerDark = {
  ...PendingMarkerLight,
  parameters: { theme: "dark" },
} satisfies Story;
export const ConflictMarkerLight = {
  args: { scenario: "conflict-marker" },
  parameters: { theme: "light" },
} satisfies Story;
export const ConflictMarkerDark = {
  ...ConflictMarkerLight,
  parameters: { theme: "dark" },
} satisfies Story;
export const RestrictedMarkerLight = {
  args: { scenario: "restricted-marker" },
  parameters: { theme: "light" },
} satisfies Story;
export const RestrictedMarkerDark = {
  ...RestrictedMarkerLight,
  parameters: { theme: "dark" },
} satisfies Story;
