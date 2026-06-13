const isBuiltinLocalSource = (sourceId: string) =>
  sourceId.startsWith("builtin:") && sourceId.endsWith(":local");

type IncludeSubscriptionInput = {
  sourceId: string;
  localShelfItemCount?: number | null | undefined;
  isDesktopRuntime?: boolean;
  backendOverrideEnabled?: boolean;
};

export const shouldIncludeSubscriptionInLibrary = ({
  sourceId,
}: IncludeSubscriptionInput): boolean => {
  if (!isBuiltinLocalSource(sourceId)) {
    return false;
  }

  return true;
};

export { isBuiltinLocalSource };
