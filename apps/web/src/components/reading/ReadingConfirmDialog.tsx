import { Dialog, DialogButton } from "../ui";

type ConfirmAction = {
  isOpen: boolean;
  title: string;
  message: string;
  confirmText: string;
  onConfirm: () => void | Promise<void>;
};

type ReadingConfirmDialogProps = {
  action: ConfirmAction | null;
  onClose: () => void;
};

export function ReadingConfirmDialog({
  action,
  onClose,
}: ReadingConfirmDialogProps) {
  return (
    <Dialog
      isOpen={Boolean(action?.isOpen)}
      onClose={onClose}
      title={action?.title}
      footer={
        <>
          <DialogButton variant="ghost" onClick={onClose}>
            Cancel
          </DialogButton>
          <DialogButton variant="primary" onClick={action?.onConfirm}>
            {action?.confirmText || "Confirm"}
          </DialogButton>
        </>
      }
    >
      <p>{action?.message}</p>
    </Dialog>
  );
}
