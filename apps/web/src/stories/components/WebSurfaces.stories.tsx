import { useCallback, useEffect, useRef, useState } from "react";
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
import { useStoryPortalTheme } from "../useStoryPortalTheme";

const meta = {
  title: "Components/Web/Surfaces",
  parameters: {
    layout: "fullscreen",
    docs: { story: { inline: false, height: "680px" } },
  },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function DialogPreview() {
  useStoryPortalTheme();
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

interface ToastReviewProps {
  message: string;
  type: "error" | "warning" | "success";
  recoveryMessage?: string;
}

function ToastReviewContent({
  message,
  type,
  recoveryMessage = message,
  onReplay,
}: ToastReviewProps & { onReplay: () => void }) {
  const { addToast } = useToast();
  const shownRef = useRef(false);

  useEffect(() => {
    if (shownRef.current) return;
    shownRef.current = true;
    // Actionable production toasts stay visible until acted on or dismissed.
    const replayAction = { label: "Replay", onClick: onReplay };
    addToast(
      message,
      type,
      undefined,
      type === "success"
        ? replayAction
        : {
            label: "Try again",
            onClick: () =>
              addToast(recoveryMessage, "success", undefined, replayAction),
          },
    );
  }, [addToast, message, onReplay, recoveryMessage, type]);

  return (
    <StorySection
      title="Notification review"
      description="Dismiss the notification or try its action. Replay restores the initial state."
    >
      <Button variant="secondary" onClick={onReplay}>
        Replay notification
      </Button>
    </StorySection>
  );
}

function ToastReviewSurface(props: ToastReviewProps) {
  const [revision, setRevision] = useState(0);
  const replay = useCallback(() => setRevision((value) => value + 1), []);

  return (
    <ToastProvider key={revision}>
      <ToastReviewContent {...props} onReplay={replay} />
    </ToastProvider>
  );
}

type ConfirmationPhase = "confirm" | "busy" | "failed";

function DestructiveConfirmationPreview({
  initialPhase = "confirm",
}: {
  initialPhase?: ConfirmationPhase;
}) {
  useStoryPortalTheme();
  const [isOpen, setIsOpen] = useState(true);
  const [phase, setPhase] = useState(initialPhase);
  const [removed, setRemoved] = useState(false);

  const complete = () => {
    setRemoved(true);
    setIsOpen(false);
  };

  return (
    <StorySection
      title="Saved account"
      description="This preview changes only the sample saved session."
    >
      <p className="mb-4 text-text-secondary" role="status">
        {removed
          ? "The saved session was removed from this device. Your account and synced learning data are unchanged."
          : "maya@example.com is saved on this device."}
      </p>
      <Button
        variant="secondary"
        onClick={() => {
          setRemoved(false);
          setPhase(initialPhase);
          setIsOpen(true);
        }}
      >
        Show confirmation
      </Button>
      <ConfirmDialog
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        onConfirm={() => {
          if (phase === "busy") return;
          if (phase === "failed") complete();
          else setPhase("busy");
        }}
        title="Remove account from this device?"
        message={
          <div className="space-y-4">
            <p>
              {phase === "failed"
                ? "We couldn't remove the saved session for maya@example.com. Nothing was removed. Try again."
                : phase === "busy"
                  ? "The saved session for maya@example.com is being removed."
                  : "The saved session for maya@example.com will be removed."}{" "}
              Your account and synced learning data will not be deleted.
            </p>
            {phase === "busy" ? (
              <fieldset className="space-y-2 border-t border-border pt-3">
                <legend className="text-xs text-text-muted">
                  Fixture controls
                </legend>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="secondary"
                    onClick={() => setPhase("failed")}
                  >
                    Simulate failure
                  </Button>
                  <Button variant="secondary" onClick={complete}>
                    Simulate success
                  </Button>
                </div>
              </fieldset>
            ) : null}
          </div>
        }
        confirmText={
          phase === "busy"
            ? "Removing…"
            : phase === "failed"
              ? "Try again"
              : "Remove"
        }
        confirmVariant="danger"
        confirmDisabled={phase === "busy"}
      />
    </StorySection>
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

export const ActionableWarningToast = {
  render: () => (
    <ToastReviewSurface
      type="warning"
      message="We couldn't sync your settings. Your changes remain saved on this device."
      recoveryMessage="Your settings are up to date."
    />
  ),
} satisfies Story;

export const ActionableErrorToast = {
  render: () => (
    <ToastReviewSurface
      type="error"
      message="We couldn't load your podcast subscriptions. Try again."
      recoveryMessage="Your podcast subscriptions are up to date."
    />
  ),
} satisfies Story;

export const SuccessToast = {
  render: () => (
    <ToastReviewSurface type="success" message="Saved learning preference" />
  ),
} satisfies Story;

export const DestructiveConfirmation = {
  render: () => <DestructiveConfirmationPreview />,
} satisfies Story;

export const BusyDestructiveConfirmation = {
  render: () => <DestructiveConfirmationPreview initialPhase="busy" />,
} satisfies Story;

export const FailedDestructiveConfirmation = {
  render: () => <DestructiveConfirmationPreview initialPhase="failed" />,
} satisfies Story;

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
