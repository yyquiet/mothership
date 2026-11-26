/** Accept only a complete native result whose sole sandbox belongs to this create attempt. */
export function uniqueNativeAttemptId(result: unknown, key: string, attemptId: string): string | undefined {
  const list = result as {
    items?: { id?: unknown; metadata?: Record<string, unknown> }[];
    pagination?: { totalItems?: unknown; hasNextPage?: unknown };
  } | null;
  if (
    !Array.isArray(list?.items) ||
    list.items.length !== 1 ||
    list.pagination?.totalItems !== 1 ||
    list.pagination.hasNextPage !== false
  )
    return;
  const item = list.items[0];
  if (typeof item?.id === "string" && item.id && item.metadata?.[key] === attemptId) return item.id;
}
