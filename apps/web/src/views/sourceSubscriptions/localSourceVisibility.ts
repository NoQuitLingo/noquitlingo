const isBuiltinLocalSource = (sourceId: string) =>
  sourceId.startsWith("builtin:") && sourceId.endsWith(":local");

type IncludeSubscriptionInput = {
  sourceId: string;
  localShelfItemCount: number | null | undefined;
  isDesktopRuntime: boolean;
  backendOverrideEnabled: boolean;
};

export const shouldIncludeSubscriptionInLibrary = ({
  sourceId,
  localShelfItemCount,
  isDesktopRuntime,
  backendOverrideEnabled,
}: IncludeSubscriptionInput): boolean => {
  if (!isBuiltinLocalSource(sourceId)) {
    return true;
  }

  if (isDesktopRuntime && backendOverrideEnabled && localShelfItemCount === 0) {
    return true;
  }

  return (
    localShelfItemCount === undefined ||
    localShelfItemCount === null ||
    localShelfItemCount > 0
  );
};

export { isBuiltinLocalSource };
