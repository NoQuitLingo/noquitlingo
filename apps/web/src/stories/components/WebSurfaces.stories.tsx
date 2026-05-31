import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";

import {
  Button,
  Card,
  Dialog,
  DialogButton,
  ToastProvider,
  useToast,
} from "../../components/ui";
import { StoryGrid, StorySection } from "../storybook-layout";

const meta = {
  title: "Components/Web/Surfaces",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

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

export const CardsAndOverlays: Story = {
  render: () => (
    <ToastProvider>
      <div className="space-y-5">
        <StorySection title="Cards" description="Real Card variants and actions.">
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
      </div>
    </ToastProvider>
  ),
};
