import { contextBridge, ipcRenderer } from "electron";
import {
  type ContextInspectorCursorPoint,
  type ContextInspectorPointerMode,
  type ContextInspectorSurfaceRect,
  type CurrentActivityInspectorStateV1,
  type NoQuitLingoContextInspectorApi,
} from "../shared/ipc";
import { CONTEXT_INSPECTOR_IPC_CHANNELS as IPC_CHANNELS } from "../shared/contextInspectorIpcChannels";

contextBridge.exposeInMainWorld("noQuitLingoContextInspector", {
  getState: async () => {
    return (await ipcRenderer.invoke(
      IPC_CHANNELS.contextInspectorGetState,
    )) as CurrentActivityInspectorStateV1;
  },
  subscribe: (listener: (state: CurrentActivityInspectorStateV1) => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      state: CurrentActivityInspectorStateV1,
    ) => listener(state);
    ipcRenderer.on(IPC_CHANNELS.contextInspectorStateChanged, handler);
    return () => {
      ipcRenderer.removeListener(
        IPC_CHANNELS.contextInspectorStateChanged,
        handler,
      );
    };
  },
  setPointerMode: (mode: ContextInspectorPointerMode) => {
    ipcRenderer.send(IPC_CHANNELS.contextInspectorSetPointerMode, mode);
  },
  setSurfaceRegions: (
    regions: ContextInspectorSurfaceRect[],
    layout: string,
  ) => {
    ipcRenderer.send(
      IPC_CHANNELS.contextInspectorSetSurfaceRegions,
      regions,
      layout,
    );
  },
  getCursorScreenPoint: () =>
    ipcRenderer.invoke(
      IPC_CHANNELS.contextInspectorGetCursorPoint,
    ) as Promise<ContextInspectorCursorPoint>,
  ready: () => {
    ipcRenderer.send(IPC_CHANNELS.contextInspectorReady);
  },
  close: () => {
    ipcRenderer.send(IPC_CHANNELS.contextInspectorClose);
  },
} satisfies NoQuitLingoContextInspectorApi);
