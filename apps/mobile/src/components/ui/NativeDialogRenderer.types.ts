import type { NativeDialogRequest } from "./nativeDialog";

export type PresentedNativeDialogRequest = Omit<
  NativeDialogRequest,
  "cancelLabel" | "confirmLabel" | "message" | "title"
> & {
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
};

export interface NativeDialogRendererProps {
  request: PresentedNativeDialogRequest;
  visible: boolean;
  onResolve: (confirmed: boolean) => void;
}
