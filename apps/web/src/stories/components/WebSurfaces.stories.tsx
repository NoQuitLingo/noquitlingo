import { useEffect, useRef, useState } from "react";
import type React from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  Check,
  Download,
  Loader2,
  MoreHorizontal,
  RefreshCw,
  X,
} from "lucide-react";

import {
  Button,
  Card,
  ConfirmDialog,
  Dialog,
  DialogButton,
  ToastProvider,
  useToast,
} from "../../components/ui";
import { CoverRevealPlaceholder } from "../../components/ui/CoverRevealPlaceholder";
import {
  coverOverlayActionButtonBaseClass,
  coverOverlayActionButtonClass,
  coverOverlayActionMenuButtonClass,
  coverOverlayActionStateClass,
} from "../../views/shared/coverActionStyles";
import { StoryGrid, StorySection } from "../storybook-layout";

const meta = {
  title: "Components/Web/Surfaces",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const noop = () => {};

function DialogPreview() {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <>
      <Button variant="secondary" onClick={() => setIsOpen(true)}>
        Open dialog
      </Button>
      <Dialog
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        title="Review enrollment"
        footer={
          <>
            <DialogButton variant="ghost" onClick={() => setIsOpen(false)}>
              Cancel
            </DialogButton>
            <DialogButton onClick={() => setIsOpen(false)}>
              Add to review
            </DialogButton>
          </>
        }
      >
        <p>
          This dialog uses the real shared Dialog component and production token
          classes.
        </p>
      </Dialog>
    </>
  );
}

function ToastPreview() {
  const { addToast } = useToast();

  return (
    <div className="flex flex-wrap gap-3">
      <Button onClick={() => addToast("Saved learning preference", "success")}>
        Success toast
      </Button>
      <Button
        variant="outline"
        onClick={() => addToast("Transcript still processing", "warning")}
      >
        Warning toast
      </Button>
      <Button
        variant="danger"
        onClick={() => addToast("Could not sync offline queue", "error")}
      >
        Error toast
      </Button>
    </div>
  );
}

function AutoToastPreview({
  message,
  type,
}: {
  message: string;
  type: "error" | "warning";
}) {
  const { addToast } = useToast();
  const shownRef = useRef(false);

  useEffect(() => {
    if (shownRef.current) return;
    shownRef.current = true;
    addToast(message, type, 60_000, {
      label: "Try again",
      onClick: noop,
    });
  }, [addToast, message, type]);

  return (
    <div className="min-h-[360px] bg-surface-canvas p-8">
      <h2 className="text-xl font-semibold text-text-primary">
        Actionable {type} notification
      </h2>
      <p className="mt-2 max-w-lg text-sm leading-6 text-text-secondary">
        The notification remains visible for visual review and provides a direct
        recovery action.
      </p>
    </div>
  );
}

function CoverOverlayActionState({
  label,
  className,
  children,
}: {
  label: string;
  className: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between rounded-xl border border-border bg-surface-card p-3">
      <span className="text-xs font-semibold text-text-secondary">{label}</span>
      <button type="button" className={className} aria-label={label}>
        {children}
      </button>
    </div>
  );
}

export const ActionableWarningToast: Story = {
  render: () => (
    <ToastProvider>
      <AutoToastPreview
        type="warning"
        message="We couldn't sync your settings. Your changes remain saved on this device."
      />
    </ToastProvider>
  ),
};

export const ActionableErrorToast: Story = {
  render: () => (
    <ToastProvider>
      <AutoToastPreview
        type="error"
        message="We couldn't load your podcast subscriptions. Try again."
      />
    </ToastProvider>
  ),
};

export const DestructiveConfirmation: Story = {
  render: () => (
    <ConfirmDialog
      isOpen
      onClose={noop}
      onConfirm={noop}
      title="Remove account from this device?"
      message="The saved session for maya@example.com will be removed. The account and synced learning data will not be deleted."
      confirmText="Remove"
      confirmVariant="danger"
    />
  ),
};

export const BusyDestructiveConfirmation: Story = {
  render: () => (
    <ConfirmDialog
      isOpen
      onClose={noop}
      onConfirm={noop}
      title="Remove account from this device?"
      message="The saved session for maya@example.com is being removed. The account and synced learning data will not be deleted."
      confirmText="Removing…"
      confirmVariant="danger"
      confirmDisabled
    />
  ),
};

function ArtworkLoadingPreview() {
  return (
    <StorySection
      title="Artwork loading"
      description="The shared image-only placeholder adapts to square, portrait, and compact covers without covering metadata."
    >
      <div className="flex flex-wrap items-end gap-4">
        {[
          { label: "Square", width: 160, height: 160 },
          { label: "Portrait", width: 112, height: 168 },
          { label: "Compact", width: 56, height: 56 },
        ].map(({ label, width, height }) => (
          <div key={label} className="space-y-2">
            <div
              className="relative overflow-hidden rounded-xl"
              style={{ width, height }}
            >
              <CoverRevealPlaceholder />
            </div>
            <p className="text-xs text-text-muted">{label}</p>
          </div>
        ))}
      </div>
    </StorySection>
  );
}

export const ArtworkLoadingLight: Story = {
  parameters: { theme: "light" },
  render: () => <ArtworkLoadingPreview />,
};

export const ArtworkLoadingDark: Story = {
  parameters: { theme: "dark" },
  render: () => <ArtworkLoadingPreview />,
};

export const CardsAndOverlays: Story = {
  render: () => (
    <ToastProvider>
      <div className="space-y-5">
        <StorySection
          title="Cards"
          description="Real Card variants and actions."
        >
          <StoryGrid>
            {(["default", "elevated", "outline", "highlight"] as const).map(
              (variant) => (
                <Card
                  key={variant}
                  variant={variant}
                  title={`${variant} card`}
                  subtitle="Study state summary"
                  actions={
                    <>
                      <Button size="sm" variant="secondary">
                        Details
                      </Button>
                      <Button size="sm">Continue</Button>
                    </>
                  }
                >
                  <p>
                    Cards should keep long-form learning context readable while
                    preserving clear action hierarchy.
                  </p>
                </Card>
              ),
            )}
          </StoryGrid>
        </StorySection>
        <StorySection title="Dialog And Toast">
          <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
            <DialogPreview />
            <ToastPreview />
          </div>
        </StorySection>
        <StorySection
          title="Cover Overlay Actions"
          description="Shared cover action styles used by library, subscription, and visual-reading cards."
        >
          <StoryGrid>
            <CoverOverlayActionState
              label="Default"
              className={coverOverlayActionButtonClass}
            >
              <Download className="h-4 w-4" />
            </CoverOverlayActionState>
            <CoverOverlayActionState
              label="Menu"
              className={coverOverlayActionMenuButtonClass}
            >
              <MoreHorizontal className="h-4 w-4" />
            </CoverOverlayActionState>
            <CoverOverlayActionState
              label="Busy"
              className={`${coverOverlayActionButtonBaseClass} ${coverOverlayActionStateClass.busy}`}
            >
              <Loader2 className="h-4 w-4 animate-spin" />
            </CoverOverlayActionState>
            <CoverOverlayActionState
              label="Completed"
              className={`${coverOverlayActionButtonBaseClass} ${coverOverlayActionStateClass.completed}`}
            >
              <Check className="h-4 w-4" />
            </CoverOverlayActionState>
            <CoverOverlayActionState
              label="Retry"
              className={`${coverOverlayActionButtonBaseClass} ${coverOverlayActionStateClass.retry}`}
            >
              <RefreshCw className="h-4 w-4" />
            </CoverOverlayActionState>
            <CoverOverlayActionState
              label="Unavailable"
              className={`${coverOverlayActionButtonBaseClass} ${coverOverlayActionStateClass.unavailable}`}
            >
              <X className="h-4 w-4" />
            </CoverOverlayActionState>
          </StoryGrid>
        </StorySection>
      </div>
    </ToastProvider>
  ),
};
