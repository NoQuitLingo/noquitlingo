import type { ContentUploadKind } from "@lumoralingo/api";
import type { ContentUploadDestinationChoice } from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";
import { Dialog, DialogButton } from "../../components/ui/Dialog";

const labels = {
  reading: "sources:library.title",
  comic: "content:comic.title",
  audiobook: "content:audiobook.title",
} as const;

export function ContentUploadDestinationDialog({
  choices,
  canConfirm,
  onChoose,
  onConfirm,
  onCancel,
}: {
  choices: readonly ContentUploadDestinationChoice[];
  canConfirm: boolean;
  onChoose: (id: number, destination: ContentUploadKind) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  return (
    <Dialog
      isOpen={choices.length > 0}
      onClose={onCancel}
      title={t("sources:uploads.destination.title")}
      description={t("sources:uploads.destination.message")}
      footer={
        <>
          <DialogButton onClick={onCancel}>
            {t("common:actions.cancel")}
          </DialogButton>
          <DialogButton
            variant="primary"
            disabled={!canConfirm}
            onClick={onConfirm}
          >
            {t("common:actions.add")}
          </DialogButton>
        </>
      }
    >
      <div className="max-h-[50dvh] space-y-4 overflow-y-auto">
        {choices.map((choice) => (
          <fieldset key={choice.id} className="min-w-0 space-y-2">
            <legend
              dir="auto"
              className="mb-2 w-full break-words text-sm font-semibold text-text-primary"
            >
              {choice.name}
            </legend>
            <div className="flex flex-wrap gap-3">
              {choice.destinations.map((destination) => (
                <label
                  key={destination}
                  className="inline-flex min-h-10 cursor-pointer items-center gap-2 text-sm text-text-primary"
                >
                  <input
                    type="radio"
                    name={`upload-destination-${choice.id}`}
                    checked={choice.selected === destination}
                    onChange={() => onChoose(choice.id, destination)}
                    className="accent-action-primary-bg"
                  />
                  {t(labels[destination])}
                </label>
              ))}
            </div>
          </fieldset>
        ))}
      </div>
    </Dialog>
  );
}
