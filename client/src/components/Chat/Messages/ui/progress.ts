import { z } from 'zod';
import {
  executionTraceSchema,
  executionEventSchema,
  sanitizeExecutionText,
} from '@lorehelm/data-provider';
import type useLocalize from '~/hooks/useLocalize';
import { auditProductText } from '../Content/terminology';

const progressSchema = executionTraceSchema
  .pick({ runId: true, startedAt: true, status: true })
  .extend({
    events: z
      .array(
        executionEventSchema.pick({
          type: true,
          status: true,
          title: true,
          shortSummary: true,
          executed: true,
          plugin: true,
        }),
      )
      .max(512),
  });

export function pendingProgress(
  value: unknown,
  localize?: ReturnType<typeof useLocalize>,
): {
  runId?: string;
  startedAt?: string;
  toolCallCount?: number;
  title?: string;
  summary?: string;
  finished: boolean;
} {
  const parsed = progressSchema.safeParse(value);
  if (!parsed.success) return { finished: false };
  const trace = parsed.data;
  const event = trace.events.findLast((item) => item.status === 'RUNNING') ?? trace.events.at(-1);
  return {
    runId: trace.runId,
    startedAt: trace.startedAt,
    toolCallCount: trace.events.filter((item) => item.type === 'TOOL' && item.executed).length,
    title: event?.title
      ? sanitizeExecutionText(localize ? auditProductText(event, 'title', localize) : event.title)
      : undefined,
    summary: event?.shortSummary
      ? sanitizeExecutionText(
          localize ? auditProductText(event, 'shortSummary', localize) : event.shortSummary,
          400,
        )
      : undefined,
    finished: trace.status !== 'RUNNING',
  };
}
