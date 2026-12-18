const operations = new Map<string, Promise<void>>();

/** Serializes source deletion and distribution work within the API process. */
export async function withKnowledgeBaseLifecycle<T>(
  knowledgeBaseId: string,
  operation: () => Promise<T>,
): Promise<T> {
  const previous = operations.get(knowledgeBaseId) ?? Promise.resolve();
  const result = previous.then(operation);
  const settled = result.then(
    () => undefined,
    () => undefined,
  );
  operations.set(knowledgeBaseId, settled);
  try {
    return await result;
  } finally {
    if (operations.get(knowledgeBaseId) === settled) operations.delete(knowledgeBaseId);
  }
}
