import type { NativeDialogRequest } from "./nativeDialog";

export type PresentedNativeDialogRequest = Omit<
  NativeDialogRequest,
  | "cancelLabel"
  | "confirmLabel"
  | "message"
  | "title"
  | "iosDetails"
  | "scrollableDetails"
> & {
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  scrollableDetails?: { actionLabel: string; title: string; content: string };
  iosDetails?: NonNullable<NativeDialogRequest["iosDetails"]> & {
    closeLabel: string;
  };
};

export interface NativeDialogRendererProps {
  request: PresentedNativeDialogRequest;
  visible: boolean;
  onResolve: (confirmed: boolean) => void;
}
