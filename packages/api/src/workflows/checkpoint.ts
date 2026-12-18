import { z } from 'zod';
import { workflowValueSchema } from '@lorehelm/data-provider';
import type { WorkflowObject, WorkflowValue, WorkflowWaitingInput } from '@lorehelm/data-provider';
import { assertSafeValue, WorkflowError } from './validation';

const inputPath = z
  .string()
  .min(1)
  .max(300)
  .refine((path) =>
    path
      .split('.')
      .every(
        (key) =>
          /^[A-Za-z0-9_-]+$/.test(key) && !['__proto__', 'prototype', 'constructor'].includes(key),
      ),
  );

export const workflowWaitingSchema: z.ZodType<WorkflowWaitingInput> = z
  .object({
    nodeId: z.string().max(64),
    question: z.string().min(1).max(4000),
    fields: z.array(inputPath).min(1).max(32),
    fieldSchemas: z
      .array(
        z
          .object({
            name: inputPath,
            label: z.string().max(160).optional(),
            schema: z.record(workflowValueSchema),
          })
          .strict(),
      )
      .max(32)
      .optional(),
    revision: z.number().int().min(0),
  })
  .strict();
type WorkflowClock = {
  current_time: string;
  current_date: string;
  time_zone: string;
};

const clockSchema: z.ZodType<WorkflowClock> = z
  .object({
    current_time: z.string().max(40),
    current_date: z.string().max(40),
    time_zone: z.string().max(100),
  })
  .strict();

export type WorkflowCheckpoint = {
  versionId: string;
  versionDigest: string;
  input: WorkflowObject;
  outputs: WorkflowObject;
  skipped: string[];
  nodeId: string;
  nodeState?: WorkflowValue;
  result?: WorkflowValue;
  clock?: WorkflowClock;
  chatContext?: string;
  waiting: WorkflowWaitingInput;
  answerScope?: 'workflow' | 'node';
};
const checkpointSchema: z.ZodType<WorkflowCheckpoint> = z
  .object({
    versionId: z.string().uuid(),
    versionDigest: z.string().length(64),
    input: z.record(workflowValueSchema),
    outputs: z.record(workflowValueSchema),
    skipped: z.array(z.string().max(64)).max(64),
    nodeId: z.string().max(64),
    nodeState: workflowValueSchema.optional(),
    result: workflowValueSchema.optional(),
    clock: clockSchema.optional(),
    chatContext: z.string().max(10000).optional(),
    waiting: workflowWaitingSchema,
    answerScope: z.enum(['workflow', 'node']).optional(),
  })
  .strict();
export function parseWorkflowCheckpoint(value: string): WorkflowCheckpoint {
  try {
    const checkpoint = checkpointSchema.parse(JSON.parse(value));
    assertSafeValue(checkpoint as import('@lorehelm/data-provider').WorkflowValue, 8 * 1024 * 1024);
    return checkpoint;
  } catch {
    throw new WorkflowError('WORKFLOW_CHECKPOINT_INVALID', 409);
  }
}
