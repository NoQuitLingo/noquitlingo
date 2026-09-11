export const CONTEXT_INSPECTOR_IPC_CHANNELS = {
  contextInspectorGetState: "desktop:context-inspector:get-state",
  contextInspectorStateChanged: "desktop:context-inspector:state-changed",
  contextInspectorSetPointerMode: "desktop:context-inspector:set-pointer-mode",
  contextInspectorSetSurfaceRegions:
    "desktop:context-inspector:set-surface-regions",
  contextInspectorGetCursorPoint: "desktop:context-inspector:get-cursor-point",
  contextInspectorReady: "desktop:context-inspector:ready",
  contextInspectorClose: "desktop:context-inspector:close",
} as const;
