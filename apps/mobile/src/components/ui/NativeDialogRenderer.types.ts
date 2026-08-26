import type { NativeDialogRequest } from "./nativeDialog";

export interface NativeDialogRendererProps {
  request: NativeDialogRequest;
  visible: boolean;
  onResolve: (confirmed: boolean) => void;
}
