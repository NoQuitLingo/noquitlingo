import { requireNativeView } from "expo";
import {
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
  type ReactNode,
} from "react";
import type { ViewProps } from "react-native";

export interface SelectionRequest {
  epoch: string;
  authorityId: number;
  requestId: number;
  key: string;
  warm: boolean;
}
export interface HostFrame {
  epoch: string;
  authorityId: number;
  ackRequestId: number;
  selectedKey: string;
  active: boolean;
  loadingNativeID?: string;
  traceEnabled?: boolean;
  pages: { key: string; nativeID: string }[];
}
export interface HostHandle {
  selectFromAccessibility(
    epoch: string,
    authority: number,
    key: string,
  ): Promise<void>;
}
interface NativeProps extends ViewProps {
  ref?: Ref<HostHandle>;
  modelJson: string;
  onSelectionRequest(event: { nativeEvent: SelectionRequest }): void;
}
const NativeHost = requireNativeView<NativeProps>("NoQuitLingoNativeTabs");

export function OwnedTabsHost({
  frame,
  onRequest,
  hostRef,
  children,
  ...props
}: ViewProps & {
  frame: HostFrame;
  hostRef: Ref<HostHandle>;
  children?: ReactNode;
  onRequest(event: SelectionRequest): void;
}) {
  const input = JSON.stringify(frame);
  const revision = useRef(0);
  const [modelJson, setModelJson] = useState<string | null>(null);
  useLayoutEffect(() => {
    setModelJson(
      JSON.stringify({ ...JSON.parse(input), revision: ++revision.current }),
    );
  }, [input]);
  if (modelJson === null) return null;
  return (
    <NativeHost
      {...props}
      ref={hostRef}
      modelJson={modelJson}
      collapsable={false}
      onSelectionRequest={(event) => onRequest(event.nativeEvent)}
    >
      {children}
    </NativeHost>
  );
}
