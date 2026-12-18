import type { TKnowledgeIndexingProgress } from '@lorehelm/data-provider';

export type KnowledgeProgressUpdate = Pick<TKnowledgeIndexingProgress, 'stage'> &
  Partial<Pick<TKnowledgeIndexingProgress, 'current' | 'total' | 'message'>>;
export type KnowledgeProgressReporter = (update: KnowledgeProgressUpdate) => Promise<void>;

export const KNOWLEDGE_RUN_LEASE_MS = 120_000;

export function knowledgeProgress(
  indexingRunId: string,
  startedAt: string,
  update: KnowledgeProgressUpdate,
): TKnowledgeIndexingProgress {
  const current = update.current ?? null;
  const total = update.total ?? null;
  return {
    indexingRunId,
    startedAt,
    updatedAt: new Date().toISOString(),
    stage: update.stage,
    message: update.message ?? null,
    current,
    total,
    percent:
      current !== null && total !== null && total > 0
        ? Math.min(100, Math.floor((100 * current) / total))
        : null,
  };
}
