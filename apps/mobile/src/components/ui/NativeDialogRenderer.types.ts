import type { NativeDialogRequest, NativeDialogResult } from "./nativeDialog";

export type PresentedNativeDialogRequest = Omit<
  NativeDialogRequest,
  | "cancelLabel"
  | "confirmLabel"
  | "message"
  | "title"
  | "iosDetails"
  | "scrollableDetails"
  | "input"
> & {
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  input?: { label: string; maxLength: number };
  scrollableDetails?: { actionLabel: string; title: string; content: string };
  iosDetails?: NonNullable<NativeDialogRequest["iosDetails"]> & {
    closeLabel: string;
  };
};

export interface NativeDialogRendererProps {
  request: PresentedNativeDialogRequest;
  visible: boolean;
  onResolve: (result: NativeDialogResult) => void;
}
