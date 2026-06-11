class ExpoEventEmitter {
  addListener() {
    return { remove: () => undefined };
  }

  removeAllListeners() {
    return undefined;
  }
}

export const EventEmitter = ExpoEventEmitter;
export class NativeModule {}
export class SharedObject {}
export class SharedRef {}

export function requireNativeModule() {
  return {};
}

export function requireOptionalNativeModule() {
  return null;
}

export function registerWebModule() {
  return undefined;
}

export function reloadAppAsync() {
  return Promise.resolve();
}

export function installOnUIRuntime() {
  return undefined;
}

export function isRunningInExpoGo() {
  return false;
}

export function getExpoGoProjectConfig() {
  return null;
}

export function disableErrorHandling() {
  return undefined;
}

export function registerRootComponent() {
  return undefined;
}

export function useEvent(_emitter: unknown, _eventName: string, initialValue?: unknown) {
  return initialValue ?? null;
}

export function useEventListener() {
  return undefined;
}
