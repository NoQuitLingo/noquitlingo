export function reserveEpubDetailRequest(
  bookId: string,
  details: Record<string, unknown>,
  reservedBookIds: Set<string>,
): boolean {
  if (!bookId || details[bookId] || reservedBookIds.has(bookId)) {
    return false;
  }

  reservedBookIds.add(bookId);
  return true;
}
