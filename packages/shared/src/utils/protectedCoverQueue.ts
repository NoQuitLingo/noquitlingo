export const releaseQueuedProtectedCovers = (
  queued: Set<string>,
  pending: Iterable<string>,
  completed: Record<string, string> | Set<string>,
) => {
  const completedUrls =
    completed instanceof Set ? completed : new Set(Object.keys(completed));

  for (const url of pending) {
    if (!completedUrls.has(url)) {
      queued.delete(url);
    }
  }
};
