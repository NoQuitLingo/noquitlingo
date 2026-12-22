import { useI18n } from "@noquitlingo/i18n/react";
import { Dialog, DialogButton } from "../ui";

type ConfirmAction = {
  isOpen: boolean;
  title: string;
  message: string;
  confirmText: string;
  onConfirm: () => void | Promise<void>;
  onCancel?: () => void;
};

type ReadingConfirmDialogProps = {
  action: ConfirmAction | null;
  onClose: () => void;
};

export function ReadingConfirmDialog({
  action,
  onClose,
}: ReadingConfirmDialogProps) {
  const { t } = useI18n();
  const handleClose = () => {
    action?.onCancel?.();
    onClose();
  };

  return (
    <Dialog
      isOpen={Boolean(action?.isOpen)}
      onClose={handleClose}
      title={action?.title}
      footer={
        <>
          <DialogButton variant="ghost" onClick={handleClose}>
            {t("common:actions.cancel")}
          </DialogButton>
          <DialogButton variant="primary" onClick={action?.onConfirm}>
            {action?.confirmText || t("common:actions.confirm")}
          </DialogButton>
        </>
      }
    >
      <p>{action?.message}</p>
    </Dialog>
  );
}
